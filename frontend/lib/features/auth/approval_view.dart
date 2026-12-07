import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/constants.dart';
import 'auth_controller.dart';

/// VIEW: "Awaiting approval" for a new phone. Retries every 30 s on its own; "Check
/// again" retries now (with a short cooldown). Credentials are kept in memory only.
class ApprovalView extends ConsumerStatefulWidget {
  const ApprovalView({super.key});

  @override
  ConsumerState<ApprovalView> createState() => _ApprovalViewState();
}

class _ApprovalViewState extends ConsumerState<ApprovalView> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    // Re-render once a second for the cooldown and "last checked" texts.
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(authControllerProvider);
    if (s is! AwaitingApproval) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final now = DateTime.now();
    final coolingDown = s.cooldownUntil != null && now.isBefore(s.cooldownUntil!);
    final ago = s.lastChecked == null ? null : now.difference(s.lastChecked!).inSeconds;

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(Icons.hourglass_top_rounded, size: 72, color: theme.colorScheme.primary),
                  const SizedBox(height: 16),
                  Text(
                    'Awaiting approval',
                    textAlign: TextAlign.center,
                    style: theme.textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'This phone is new. An administrator must approve it before calls can be '
                    'uploaded. We check every ${kApprovalRetryInterval.inSeconds} seconds; you can '
                    'keep this screen open.',
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 8),
                  Text(
                    s.email,
                    textAlign: TextAlign.center,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  if (s.error != null) ...[
                    const SizedBox(height: 16),
                    Text(
                      s.error!,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: theme.colorScheme.error),
                    ),
                  ],
                  const SizedBox(height: 32),
                  FilledButton.icon(
                    key: const Key('checkAgain'),
                    onPressed: (s.checking || coolingDown)
                        ? null
                        : () => ref.read(authControllerProvider.notifier).checkAgain(),
                    icon: s.checking
                        ? const SizedBox.square(
                            dimension: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.refresh),
                    label: Text(s.checking ? 'Checking…' : 'Check again'),
                  ),
                  const SizedBox(height: 8),
                  if (ago != null)
                    Text(
                      'Last checked ${ago < 5 ? 'just now' : '$ago s ago'}',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall,
                    ),
                  const SizedBox(height: 24),
                  TextButton(
                    onPressed: () => ref.read(authControllerProvider.notifier).cancelApproval(),
                    child: const Text('Use a different account'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
