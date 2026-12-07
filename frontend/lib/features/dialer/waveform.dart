import 'dart:math';

import 'package:material_ui/material_ui.dart';

/// Animated "sound on" bars shown while a call is being recorded.
class RecordingWaveform extends StatefulWidget {
  const RecordingWaveform({
    super.key,
    required this.active,
    this.color,
    this.bars = 28,
    this.height = 72,
  });

  final bool active;
  final Color? color;
  final int bars;
  final double height;

  @override
  State<RecordingWaveform> createState() => _RecordingWaveformState();
}

class _RecordingWaveformState extends State<RecordingWaveform> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 2),
  );
  late final List<double> _phase = List.generate(
    widget.bars,
    (i) => Random(i * 7919).nextDouble() * 2 * pi,
  );

  @override
  void initState() {
    super.initState();
    if (widget.active) _c.repeat();
  }

  @override
  void didUpdateWidget(RecordingWaveform old) {
    super.didUpdateWidget(old);
    if (widget.active && !_c.isAnimating) _c.repeat();
    if (!widget.active && _c.isAnimating) _c.stop();
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final color = widget.color ?? Theme.of(context).colorScheme.primary;
    return Semantics(
      label: widget.active ? 'Recording in progress' : 'Not recording',
      child: SizedBox(
        height: widget.height,
        child: AnimatedBuilder(
          animation: _c,
          builder: (context, _) {
            final t = _c.value * 2 * pi;
            return Row(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                for (var i = 0; i < widget.bars; i++)
                  Container(
                    width: 4,
                    margin: const EdgeInsets.symmetric(horizontal: 2),
                    height: widget.active
                        ? widget.height *
                              (0.18 +
                                  0.82 *
                                      (0.5 + 0.5 * sin(t * 2 + _phase[i])).abs() *
                                      (0.55 + 0.45 * sin(t + i / 3)).abs())
                        : widget.height * 0.08,
                    decoration: BoxDecoration(
                      color: color.withValues(alpha: widget.active ? 0.9 : 0.3),
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

/// Pulsing red "REC" badge.
class RecBadge extends StatefulWidget {
  const RecBadge({super.key, required this.color});
  final Color color;

  @override
  State<RecBadge> createState() => _RecBadgeState();
}

class _RecBadgeState extends State<RecBadge> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  )..repeat(reverse: true);

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: widget.color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          FadeTransition(
            opacity: Tween(begin: 0.25, end: 1.0).animate(_c),
            child: Icon(Icons.fiber_manual_record, size: 14, color: widget.color),
          ),
          const SizedBox(width: 6),
          Text(
            'REC',
            style: TextStyle(color: widget.color, fontWeight: FontWeight.w700, letterSpacing: 1.2),
          ),
        ],
      ),
    );
  }
}
