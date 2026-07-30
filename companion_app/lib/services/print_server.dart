import 'dart:convert';
import 'dart:io';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shelf/shelf.dart';
import 'package:shelf/shelf_io.dart' as shelf_io;
import 'package:shelf_router/shelf_router.dart';
import 'settings_service.dart';
import 'tspl_printer.dart';
import 'escpos_printer.dart';

class PrintServer {
  static HttpServer? _server;

  static bool get isRunning => _server != null;

  static Future<void> start(int port) async {
    if (_server != null) return;

    final router = Router()
      ..get('/status', _status)
      ..post('/print/barcode', _printBarcode)
      ..post('/print/receipt', _printReceipt);

    final handler = Pipeline().addMiddleware(_cors()).addHandler(router.call);

    _server = await shelf_io.serve(handler, '127.0.0.1', port);
  }

  static Future<void> stop() async {
    await _server?.close(force: true);
    _server = null;
  }

  // ── Middleware ──────────────────────────────────────────────────────────────

  static Middleware _cors() => (Handler inner) => (Request req) async {
        if (req.method == 'OPTIONS') {
          return Response.ok('', headers: _ch);
        }
        final res = await inner(req);
        return res.change(headers: _ch);
      };

  static const _ch = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json',
  };

  // ── Handlers ────────────────────────────────────────────────────────────────

  static Future<Response> _status(Request _) async {
    final info = await PackageInfo.fromPlatform();
    return Response.ok(jsonEncode({'ok': true, 'version': info.version}));
  }

  static Future<Response> _printBarcode(Request req) async {
    try {
      final body = jsonDecode(await req.readAsString()) as Map<String, dynamic>;
      final conn = SettingsService.instance.barcodeConnection;

      if (conn == null) {
        return Response(422,
            body: jsonEncode(
                {'error': 'Barcode printer not configured in companion app'}));
      }

      final copies = (body['copies'] as num? ?? 1).toInt();

      await TsplPrinter.printBarcode(
        connection: conn,
        template: SettingsService.instance.labelTemplate,
        name: body['name'] as String? ?? '',
        barcode: body['barcode'] as String? ?? '',
        sku: body['sku'] as String? ?? '',
        price: (body['selling_price'] as num? ?? 0).toDouble(),
        showSku: body['show_sku'] as bool? ?? true,
        showPrice: body['show_price'] as bool? ?? true,
        shopName: body['shop_name'] as String? ?? '',
        details: (body['details'] as Map<String, dynamic>? ?? {})
            .map((k, v) => MapEntry(k, v.toString())),
        copies: copies,
        logoBase64: body['logo_base64'] as String? ?? '',
      );

      return Response.ok(jsonEncode({'ok': true}));
    } catch (e) {
      return Response(500, body: jsonEncode({'error': e.toString()}));
    }
  }

  static Future<Response> _printReceipt(Request req) async {
    try {
      final body = jsonDecode(await req.readAsString()) as Map<String, dynamic>;
      final conn = SettingsService.instance.receiptConnection;

      if (conn == null) {
        return Response(422,
            body: jsonEncode(
                {'error': 'Receipt printer not configured in companion app'}));
      }

      await EscPosPrinter.printReceipt(
        connection: conn,
        data: body,
      );

      return Response.ok(jsonEncode({'ok': true}));
    } catch (e) {
      return Response(500, body: jsonEncode({'error': e.toString()}));
    }
  }
}
