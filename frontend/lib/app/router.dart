import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../features/auth/approval_view.dart';
import '../features/auth/auth_controller.dart';
import '../features/auth/login_view.dart';
import '../features/auth/permissions_view.dart';
import '../features/auth/signup_view.dart';
import '../features/dialer/call_controller.dart';
import '../features/dialer/in_call_view.dart';
import 'home_shell.dart';

/// Bridges Riverpod state changes to go_router's refresh.
class _RouterRefresh extends ChangeNotifier {
  _RouterRefresh(Ref ref) {
    ref.listen(authControllerProvider, (_, _) => notifyListeners());
    ref.listen(callControllerProvider.select((c) => c.inCall), (_, _) => notifyListeners());
    ref.listen(permissionsControllerProvider, (_, _) => notifyListeners());
  }
}

/// Navigation follows state: signed out -> /login, waiting -> /approval,
/// signed in -> /home, and any live call (incoming or outgoing) -> /call.
final routerProvider = Provider<GoRouter>((ref) {
  final refresh = _RouterRefresh(ref);
  ref.onDispose(refresh.dispose);
  return GoRouter(
    initialLocation: '/',
    refreshListenable: refresh,
    redirect: (context, state) {
      final auth = ref.read(authControllerProvider);
      final inCall = ref.read(callControllerProvider).inCall;
      final here = state.matchedLocation;
      final target = switch (auth) {
        AuthRestoring() => '/',
        // Signed out: the sign-in screen, or the sign-up screen if the user opened it.
        SignedOut() => here == '/signup' ? null : '/login',
        AwaitingApproval() => '/approval',
        SignedIn() when inCall => '/call',
        // First sign-in: ask for phone permissions once.
        SignedIn() when ref.read(permissionsControllerProvider) == PermissionStep.needed =>
          '/permissions',
        SignedIn() => here.startsWith('/home') ? null : '/home',
      };
      return target == null || target == here ? null : target;
    },
    routes: [
      GoRoute(path: '/', builder: (_, _) => const _Splash()),
      GoRoute(path: '/login', builder: (_, _) => const LoginView()),
      GoRoute(path: '/signup', builder: (_, _) => const SignUpView()),
      GoRoute(path: '/approval', builder: (_, _) => const ApprovalView()),
      GoRoute(path: '/permissions', builder: (_, _) => const PermissionsView()),
      GoRoute(path: '/home', builder: (_, _) => const HomeShell()),
      GoRoute(path: '/call', builder: (_, _) => const InCallView()),
    ],
  );
});

class _Splash extends StatelessWidget {
  const _Splash();
  @override
  Widget build(BuildContext context) =>
      const Scaffold(body: Center(child: CircularProgressIndicator()));
}
