import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/util/avatar_image.dart';
import '../../core/util/ids.dart';
import 'auth_controller.dart';

/// Same rule as the server: 6-15 digits with an optional leading +.
final RegExp _phone = RegExp(r'^\+?[0-9]{6,15}$');

String _cleanPhone(String s) => s.replaceAll(RegExp(r'[\s\-().]'), '');

/// VIEW: create an account (photo, name, email, password and 1-3 phone numbers).
class SignUpView extends ConsumerStatefulWidget {
  const SignUpView({super.key});

  @override
  ConsumerState<SignUpView> createState() => _SignUpViewState();
}

class _SignUpViewState extends ConsumerState<SignUpView> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  final List<TextEditingController> _phones = [TextEditingController()];
  Uint8List? _avatar;
  bool _obscure = true;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [_name, _email, _password, _confirm, ..._phones]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    final files = await FilePicker.pickFiles(type: FileType.image);
    if (files.isEmpty) return;
    try {
      final png = await squareAvatarPng(await files.single.readAsBytes());
      if (mounted) setState(() => _avatar = png);
    } catch (_) {
      if (mounted) setState(() => _error = 'That file is not a photo we can use.');
    }
  }

  Future<void> _submit() async {
    setState(() => _error = null);
    if (!(_form.currentState?.validate() ?? false)) return;
    FocusScope.of(context).unfocus();
    setState(() => _busy = true);
    final error = await ref
        .read(authControllerProvider.notifier)
        .signup(
          name: _name.text,
          email: _email.text,
          password: _password.text,
          phoneNumbers: [for (final c in _phones) _cleanPhone(c.text)],
          avatarPng: _avatar,
        );
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Create account'),
        leading: IconButton(
          tooltip: 'Back to sign in',
          icon: const Icon(Icons.arrow_back),
          onPressed: _busy ? null : () => context.go('/login'),
        ),
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(24, 8, 24, 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Form(
                key: _form,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          CircleAvatar(
                            key: const Key('avatarPicker'),
                            radius: 48,
                            backgroundColor: theme.colorScheme.primaryContainer,
                            foregroundImage: _avatar == null ? null : MemoryImage(_avatar!),
                            child: Icon(
                              Icons.person,
                              size: 52,
                              color: theme.colorScheme.onPrimaryContainer,
                            ),
                          ),
                          Positioned(
                            right: -4,
                            bottom: -4,
                            child: IconButton.filled(
                              tooltip: 'Choose a photo',
                              onPressed: _busy ? null : _pickPhoto,
                              icon: const Icon(Icons.photo_camera_outlined, size: 20),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Profile photo (optional)',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall,
                    ),
                    const SizedBox(height: 20),
                    if (_error != null) ...[
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: theme.colorScheme.errorContainer,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Text(
                          _error!,
                          key: const Key('signupError'),
                          style: TextStyle(color: theme.colorScheme.onErrorContainer),
                        ),
                      ),
                      const SizedBox(height: 16),
                    ],
                    TextFormField(
                      key: const Key('signupName'),
                      controller: _name,
                      enabled: !_busy,
                      textInputAction: TextInputAction.next,
                      textCapitalization: TextCapitalization.words,
                      autofillHints: const [AutofillHints.name],
                      decoration: const InputDecoration(
                        labelText: 'Full name',
                        prefixIcon: Icon(Icons.badge_outlined),
                      ),
                      validator: (v) => (v == null || v.trim().isEmpty) ? 'Enter your name' : null,
                    ),
                    const SizedBox(height: 14),
                    TextFormField(
                      key: const Key('signupEmail'),
                      controller: _email,
                      enabled: !_busy,
                      keyboardType: TextInputType.emailAddress,
                      textInputAction: TextInputAction.next,
                      autofillHints: const [AutofillHints.email],
                      decoration: const InputDecoration(
                        labelText: 'Email',
                        prefixIcon: Icon(Icons.mail_outline),
                      ),
                      validator: (v) =>
                          (v == null || !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(v.trim()))
                          ? 'Enter a valid email'
                          : null,
                    ),
                    const SizedBox(height: 14),
                    TextFormField(
                      key: const Key('signupPassword'),
                      controller: _password,
                      enabled: !_busy,
                      obscureText: _obscure,
                      textInputAction: TextInputAction.next,
                      autofillHints: const [AutofillHints.newPassword],
                      decoration: InputDecoration(
                        labelText: 'Password',
                        helperText: 'At least 12 characters',
                        prefixIcon: const Icon(Icons.lock_outline),
                        suffixIcon: IconButton(
                          tooltip: _obscure ? 'Show password' : 'Hide password',
                          icon: Icon(
                            _obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                          ),
                          onPressed: () => setState(() => _obscure = !_obscure),
                        ),
                      ),
                      validator: (v) =>
                          (v == null || v.length < 12) ? 'Use at least 12 characters' : null,
                    ),
                    const SizedBox(height: 14),
                    TextFormField(
                      key: const Key('signupConfirm'),
                      controller: _confirm,
                      enabled: !_busy,
                      obscureText: _obscure,
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(
                        labelText: 'Confirm password',
                        prefixIcon: Icon(Icons.lock_outline),
                      ),
                      validator: (v) => v != _password.text ? 'Passwords do not match' : null,
                    ),
                    const SizedBox(height: 22),
                    Text('Your phone numbers', style: theme.textTheme.titleSmall),
                    const SizedBox(height: 4),
                    Text(
                      'Add up to 3 numbers you take calls on.',
                      style: theme.textTheme.bodySmall,
                    ),
                    const SizedBox(height: 10),
                    for (var i = 0; i < _phones.length; i++) ...[
                      Row(
                        children: [
                          Expanded(
                            child: TextFormField(
                              key: Key('signupPhone$i'),
                              controller: _phones[i],
                              enabled: !_busy,
                              keyboardType: TextInputType.phone,
                              textInputAction: TextInputAction.next,
                              decoration: InputDecoration(
                                labelText: 'Phone number ${i + 1}',
                                prefixIcon: const Icon(Icons.phone_outlined),
                              ),
                              validator: (v) {
                                final p = _cleanPhone(v ?? '');
                                if (!_phone.hasMatch(p)) return 'Enter a valid phone number';
                                final dup = [
                                  for (var j = 0; j < i; j++) _cleanPhone(_phones[j].text),
                                ].contains(p);
                                return dup ? 'This number is already listed' : null;
                              },
                            ),
                          ),
                          if (_phones.length > 1)
                            IconButton(
                              tooltip: 'Remove number',
                              onPressed: _busy
                                  ? null
                                  : () => setState(() => _phones.removeAt(i).dispose()),
                              icon: const Icon(Icons.remove_circle_outline),
                            ),
                        ],
                      ),
                      const SizedBox(height: 10),
                    ],
                    if (_phones.length < 3)
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          key: const Key('addPhone'),
                          onPressed: _busy
                              ? null
                              : () => setState(() => _phones.add(TextEditingController())),
                          icon: const Icon(Icons.add),
                          label: const Text('Add another number'),
                        ),
                      ),
                    const SizedBox(height: 16),
                    FilledButton(
                      key: const Key('createAccount'),
                      onPressed: _busy ? null : _submit,
                      child: _busy
                          ? const SizedBox.square(
                              dimension: 22,
                              child: CircularProgressIndicator(strokeWidth: 2.5),
                            )
                          : const Text('Create account'),
                    ),
                    const SizedBox(height: 8),
                    TextButton(
                      onPressed: _busy ? null : () => context.go('/login'),
                      child: const Text('Already have an account? Sign in'),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Numbers are only shown masked, like ${maskPhone('0771234551')}.',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
