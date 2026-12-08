import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/theme.dart';
import 'call_controller.dart';

/// VIEW: enter a number before the call; the call is recorded automatically.
class DialerView extends ConsumerWidget {
  const DialerView({super.key});

  static const _keys = [
    ('1', ''),
    ('2', 'ABC'),
    ('3', 'DEF'),
    ('4', 'GHI'),
    ('5', 'JKL'),
    ('6', 'MNO'),
    ('7', 'PQRS'),
    ('8', 'TUV'),
    ('9', 'WXYZ'),
    ('+', ''),
    ('0', ''),
    ('<', ''),
  ];

  Future<void> _call(BuildContext context, WidgetRef ref) async {
    final dialer = ref.read(dialerControllerProvider.notifier);
    final number = ref.read(dialerControllerProvider);
    final error = await ref.read(callControllerProvider.notifier).call(number);
    // The call started: next time the dialer opens empty (no leftover digits).
    if (error == null) dialer.clear();
    if (error != null && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final number = ref.watch(dialerControllerProvider);
    final dialer = ref.read(dialerControllerProvider.notifier);
    final theme = Theme.of(context);

    return SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 380),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
            child: Column(
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    const Icon(Icons.fiber_manual_record, size: 12, color: AcornColors.recording),
                    const SizedBox(width: 6),
                    Flexible(
                      child: Text(
                        'Calls are recorded automatically',
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                  ],
                ),
                const Spacer(),
                SizedBox(
                  height: 56,
                  child: FittedBox(
                    child: Text(
                      number.isEmpty ? 'Enter number' : number,
                      key: const Key('dialedNumber'),
                      style: theme.textTheme.headlineLarge?.copyWith(
                        letterSpacing: 2,
                        color: number.isEmpty ? theme.colorScheme.outline : null,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 24),
                GridView.count(
                  crossAxisCount: 3,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  mainAxisSpacing: 14,
                  crossAxisSpacing: 14,
                  childAspectRatio: 1.35,
                  children: [
                    for (final (key, letters) in _keys)
                      _Key(
                        label: key,
                        letters: letters,
                        onTap: key == '<' ? dialer.backspace : () => dialer.press(key),
                        onLongPress: key == '<' ? dialer.clear : null,
                      ),
                  ],
                ),
                const Spacer(),
                SizedBox(
                  width: 76,
                  height: 76,
                  child: FilledButton(
                    key: const Key('callButton'),
                    style: FilledButton.styleFrom(
                      backgroundColor: AcornColors.success,
                      shape: const CircleBorder(),
                      padding: EdgeInsets.zero,
                    ),
                    onPressed: dialer.valid ? () => _call(context, ref) : null,
                    child: const Icon(Icons.call, size: 34, color: Colors.white),
                  ),
                ),
                const SizedBox(height: 8),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Key extends StatelessWidget {
  const _Key({required this.label, required this.letters, required this.onTap, this.onLongPress});

  final String label;
  final String letters;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isBack = label == '<';
    return Material(
      color: theme.colorScheme.surfaceContainerHighest,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        key: Key('key_$label'),
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        onLongPress: onLongPress,
        child: Center(
          child: isBack
              ? const Icon(Icons.backspace_outlined, semanticLabel: 'Delete')
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(label, style: theme.textTheme.headlineSmall),
                    if (letters.isNotEmpty) Text(letters, style: theme.textTheme.labelSmall),
                  ],
                ),
        ),
      ),
    );
  }
}
