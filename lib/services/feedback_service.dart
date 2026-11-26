// Feedback tickets live in Axis Optic (axis-optic-ce4f2), not in this
// project. Everything goes through Axis Optic's `feedback` function, which
// checks this Axis Team sign-in and only ever shows people their own tickets.
// Developers answer them in Console, Axis Optic's developer app.

import 'dart:convert';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../core/app_version.dart';

class FeedbackException implements Exception {
  const FeedbackException(this.message);
  final String message;
  @override
  String toString() => message;
}

class FeedbackReply {
  FeedbackReply(Map m)
    : fromDeveloper = m['from'] == 'developer',
      name = '${m['name'] ?? ''}',
      text = '${m['text'] ?? ''}',
      at = _date(m['at']);
  final bool fromDeveloper;
  final String name;
  final String text;
  final DateTime? at;
}

class FeedbackTicket {
  FeedbackTicket(Map m)
    : id = '${m['id']}',
      type = m['type'] == 'Bug' ? 'Bug' : 'Improvement',
      location = '${m['location'] ?? ''}'.trim(),
      message = '${m['message'] ?? ''}',
      status = '${m['status'] ?? 'Open'}',
      reopenedCount = (m['reopened_count'] as num?)?.toInt() ?? 0,
      replies = [
        for (final r in (m['replies'] as List? ?? const []))
          if (r is Map) FeedbackReply(r),
      ],
      created = _date(m['timestamp']),
      updated = _date(m['updated_at']);
  final String id;
  final String type;
  final String location;
  final String message;

  /// "Open" | "Closed" (a developer closed it) | "Resolved" (they agreed)
  final String status;
  final int reopenedCount;
  final List<FeedbackReply> replies;
  final DateTime? created;
  final DateTime? updated;

  bool get isBug => type == 'Bug';
}

DateTime? _date(Object? v) =>
    v is num ? DateTime.fromMillisecondsSinceEpoch(v.toInt()) : null;

class FeedbackApi {
  static const endpoint =
      'https://us-central1-axis-optic-ce4f2.cloudfunctions.net/feedback';

  static Future<Map<String, dynamic>> _call(Map<String, Object?> body) async {
    final token = await FirebaseAuth.instance.currentUser?.getIdToken();
    if (token == null) {
      throw const FeedbackException('Sign in again to use feedback.');
    }
    final http.Response res;
    try {
      res = await http
          .post(
            Uri.parse(endpoint),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
            },
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 20));
    } catch (_) {
      throw const FeedbackException(
        'Couldn\'t reach Axis Optic. Check your connection and try again.',
      );
    }
    Map<String, dynamic> json = const {};
    try {
      final decoded = jsonDecode(res.body);
      if (decoded is Map<String, dynamic>) json = decoded;
    } catch (_) {}
    if (res.statusCode == 200) return json;
    throw FeedbackException(
      json['error'] as String? ?? 'Something went wrong (HTTP ${res.statusCode}).',
    );
  }

  /// This person's tickets.
  static Future<List<FeedbackTicket>> list() async {
    final r = await _call({'action': 'list'});
    return [
      for (final t in (r['tickets'] as List? ?? const []))
        if (t is Map) FeedbackTicket(t),
    ];
  }

  static Future<void> submit({
    required bool bug,
    required String location,
    required String message,
    required String name,
    String? storeId,
    String? storeName,
  }) => _call({
    'action': 'submit',
    'type': bug ? 'Bug' : 'Improvement',
    'location': location,
    'message': message,
    'submitter_name': name,
    'store_id': storeId ?? 'all',
    'store_name': ?storeName,
    'platform': kIsWeb ? 'web' : defaultTargetPlatform.name,
    'app_version': appVersion,
  });

  static Future<void> reply(String id, String text, String name) =>
      _call({'action': 'reply', 'id': id, 'text': text, 'name': name});

  /// They agree a closed ticket is done.
  static Future<void> resolve(String id) =>
      _call({'action': 'resolve', 'id': id});

  static Future<void> reopen(String id, String text, String name) =>
      _call({'action': 'reopen', 'id': id, 'text': text, 'name': name});
}
