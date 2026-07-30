import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'printer_connection.dart';
import 'printer_discovery.dart';
import 'settings_service.dart';

// TSPL commands for TVS LP 46 dlite (203 DPI, 1mm = 8 dots)
// Default label: 50mm x 30mm with 2mm gap
class TsplPrinter {
  static Future<void> printBarcode({
    required PrinterConnection connection,
    String template = 'standard',
    required String name,
    required String barcode,
    required String sku,
    required double price,
    bool showSku = true,
    bool showPrice = true,
    String shopName = '',
    Map<String, String> details = const {},
    int copies = 1,
    String logoBase64 = '',
  }) async {
    // Clamp to a sane range so the printer doesn't run forever
    final n = copies.clamp(1, 100);
    final cmds = _buildLabel(
      template,
      thermalTransfer: SettingsService.instance.thermalTransfer,
      name: name,
      barcode: barcode,
      sku: sku,
      price: price,
      showSku: showSku,
      showPrice: showPrice,
      shopName: shopName,
      details: details,
      copies: n,
      logoBase64: logoBase64,
    );
    await _sendToConnection(connection, cmds);
  }

  /// Split text into multiple TSPL TEXT lines for rotation=90 wrapping.
  /// Each wrapped "line" (vertical column) is shifted left by [spacing] dots.
  /// Returns an empty list if [text] is empty.
  static List<String> _wrapText90({
    required String text,
    required int maxChars,
    required int startX,
    required int y,
    required String font,
    required int rotation,
    required int xMultiplier,
    required int yMultiplier,
    int spacing = 35,
  }) {
    if (text.isEmpty) return [];
    if (text.length <= maxChars) {
      return ['TEXT $startX,$y,"$font",$rotation,$xMultiplier,$yMultiplier,"$text"'];
    }
    final lines = <String>[];
    int offset = 0;
    int x = startX;
    while (offset < text.length) {
      final end = (offset + maxChars).clamp(0, text.length);
      final chunk = text.substring(offset, end);
      lines.add(
          'TEXT $x,$y,"$font",$rotation,$xMultiplier,$yMultiplier,"$chunk"');
      x -= spacing;
      offset = end;
    }
    return lines;
  }

  /// Send a standalone SET RIBBON command to configure Direct Thermal vs
  /// Thermal Transfer.
  static Future<void> setPrintMode({
    required PrinterConnection connection,
    required bool thermalTransfer,
  }) async {
    final value = thermalTransfer ? 'ON' : 'OFF';
    final cmds = 'SET RIBBON $value\r\n';
    debugPrint(
        '[TsplPrinter] SET RIBBON $value (${thermalTransfer ? "thermal transfer" : "direct thermal"})');
    await _sendToConnection(connection, cmds);
  }

  static String _modeCommand(bool thermalTransfer) {
    final value = thermalTransfer ? 'ON' : 'OFF';
    return 'SET RIBBON $value\r\n';
  }

  /// Convert a base64-encoded BMP image to TSPL PUTBMP command(s).
  /// Places the logo at (10, 5) — top-left corner of the label.
  /// Returns empty string if logoBase64 is empty or invalid.
  static String _logoCommand(String logoBase64) {
    if (logoBase64.isEmpty) return '';
    try {
      // Strip data URL prefix if present
      final raw = logoBase64.contains(',')
          ? logoBase64.split(',').last
          : logoBase64;
      final bytes = base64Decode(raw);
      if (bytes.length < 60) return ''; // too small to be a valid BMP

      // Encode as hex string for PUTBMP
      final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
      return 'PUTBMP 10,5,"$hex"\r\n';
    } catch (_) {
      return '';
    }
  }

  static Future<void> testPrint({required PrinterConnection connection, int copies = 1}) async {
    final n = copies.clamp(1, 100);
    final cmds = '${_modeCommand(SettingsService.instance.thermalTransfer)}'
        'SIZE 50 mm, 30 mm\r\n'
        'GAP 2 mm, 0 mm\r\n'
        'DIRECTION 0\r\n'
        'CLS\r\n'
        'TEXT 10,5,"3",0,1,1,"TEST PRINT"\r\n'
        'TEXT 10,30,"2",0,1,1,"PocketLedger"\r\n'
        'TEXT 10,55,"1",0,1,1,"Label Printer OK"\r\n'
        'PRINT $n,1\r\n';
    await _sendToConnection(connection, cmds);
  }

  static String _buildLabel(
    String template, {
    required String name,
    required String barcode,
    required String sku,
    required double price,
    bool showSku = true,
    bool showPrice = true,
    String shopName = '',
    Map<String, String> details = const {},
    bool thermalTransfer = false,
    int copies = 1,
    String logoBase64 = '',
  }) {
    final modeLine = _modeCommand(thermalTransfer);
    final logoCmds = _logoCommand(logoBase64);
    switch (template) {
      case 'small':
        return _buildSmall(
          name: name,
          barcode: barcode,
          sku: sku,
          price: price,
          showSku: showSku,
          showPrice: showPrice,
          shopName: shopName,
          modeLine: modeLine,
          logoCmds: logoCmds,
          copies: copies,
        );
      case 'large':
        return _buildLarge(
          name: name,
          barcode: barcode,
          sku: sku,
          price: price,
          showSku: showSku,
          showPrice: showPrice,
          shopName: shopName,
          details: details,
          modeLine: modeLine,
          logoCmds: logoCmds,
          copies: copies,
        );
      default:
        return _buildStandard(
          name: name,
          barcode: barcode,
          sku: sku,
          price: price,
          showSku: showSku,
          showPrice: showPrice,
          shopName: shopName,
          details: details,
          modeLine: modeLine,
          logoCmds: logoCmds,
          copies: copies,
        );
    }
  }

  // ── 50 × 30 mm  (400 × 240 dots @203 DPI) ───────────────────────────────
  static String _buildStandard({
    required String name,
    required String barcode,
    required String sku,
    required double price,
    bool showSku = true,
    bool showPrice = true,
    String shopName = '',
    Map<String, String> details = const {},
    String modeLine = '',
    String logoCmds = '',
    int copies = 1,
  }) {
    final n = copies.clamp(1, 100);
    final b = StringBuffer();
    if (modeLine.isNotEmpty) b.write(modeLine);
    b.writeln('SIZE 50 mm, 30 mm');
    b.writeln('GAP 2 mm, 0 mm');
    b.writeln('DIRECTION 0');
    b.writeln('REFERENCE 0,0');
    b.writeln('CLS');
    if (logoCmds.isNotEmpty) b.write(logoCmds);

    const int my = 35; // Added padding
    const int barcodeY = 80; // Center-aligned barcode Y
    final bool sh = shopName.isNotEmpty;

    if (sh) {
      final s =
          shopName.length > 22 ? '${shopName.substring(0, 21)}>' : shopName;
      b.writeln('TEXT 380,$my,"2",90,1,1,"$s"');
    }

    {
      for (final line in _wrapText90(
        text: name,
        maxChars: 22,
        startX: sh ? 345 : 380,
        y: my,
        font: '2',
        rotation: 90,
        xMultiplier: 1,
        yMultiplier: 1,
        spacing: 32,
      )) {
        b.writeln(line);
      }
    }

    // Barcode centered
    {
      b.writeln(
          'BARCODE ${sh ? 290 : 325},$barcodeY,"128",40,1,90,2,2,"$barcode"');
    }

    if (showSku && sku.isNotEmpty) {
      final s = sku.length > 22 ? '${sku.substring(0, 21)}>' : sku;
      b.writeln('TEXT ${sh ? 210 : 245},$my,"2",90,1,1,"SKU: $s"');
    }

    if (showPrice) {
      b.writeln(
          'TEXT ${sh ? 175 : 210},$my,"2",90,1,1,"MRP: Rs. ${price.toStringAsFixed(2)}"');
    }

    {
      int x = sh ? 140 : 175;
      int c = 0;
      for (final e in details.entries) {
        if (c >= 2) break;
        if (e.key.trim().isEmpty) continue;
        final line = '${e.key}: ${e.value}';
        final s = line.length > 22 ? '${line.substring(0, 21)}>' : line;
        b.writeln('TEXT $x,$my,"2",90,1,1,"$s"');
        x -= 35;
        c++;
      }
    }

    b.writeln('PRINT $n,1');
    return b.toString();
  }

  // ── 40 × 20 mm  (320 × 160 dots @203 DPI) ───────────────────────────────
  static String _buildSmall({
    required String name,
    required String barcode,
    required String sku,
    required double price,
    bool showSku = true,
    bool showPrice = true,
    String shopName = '',
    String modeLine = '',
    String logoCmds = '',
    int copies = 1,
  }) {
    final n = copies.clamp(1, 100);
    final b = StringBuffer();
    if (modeLine.isNotEmpty) b.write(modeLine);
    b.writeln('SIZE 40 mm, 20 mm');
    b.writeln('GAP 2 mm, 0 mm');
    b.writeln('DIRECTION 0');
    b.writeln('REFERENCE 0,0');
    b.writeln('CLS');
    if (logoCmds.isNotEmpty) b.write(logoCmds);

    const int my = 20; // Added padding
    const int barcodeY = 50; // Center-aligned barcode Y
    final bool sh = shopName.isNotEmpty;

    if (sh) {
      final s =
          shopName.length > 35 ? '${shopName.substring(0, 34)}>' : shopName;
      b.writeln('TEXT 300,$my,"1",90,1,1,"$s"');
    }

    {
      for (final line in _wrapText90(
        text: name,
        maxChars: 35,
        startX: sh ? 280 : 300,
        y: my,
        font: '1',
        rotation: 90,
        xMultiplier: 1,
        yMultiplier: 1,
        spacing: 22,
      )) {
        b.writeln(line);
      }
    }

    {
      b.writeln(
          'BARCODE ${sh ? 240 : 260},$barcodeY,"128",28,1,90,2,2,"$barcode"');
    }

    if (showSku && sku.isNotEmpty) {
      final s = sku.length > 20 ? '${sku.substring(0, 19)}>' : sku;
      b.writeln('TEXT ${sh ? 180 : 200},$my,"1",90,1,1,"SKU:$s"');
    }

    if (showPrice) {
      b.writeln(
          'TEXT ${sh ? 160 : 180},$my,"1",90,1,1,"MRP: Rs.${price.toStringAsFixed(2)}"');
    }

    b.writeln('PRINT $n,1');
    return b.toString();
  }

  // ── 60 × 40 mm  (480 × 320 dots @203 DPI) ───────────────────────────────
  static String _buildLarge({
    required String name,
    required String barcode,
    required String sku,
    required double price,
    bool showSku = true,
    bool showPrice = true,
    String shopName = '',
    Map<String, String> details = const {},
    String modeLine = '',
    String logoCmds = '',
    int copies = 1,
  }) {
    final n = copies.clamp(1, 100);
    final b = StringBuffer();
    if (modeLine.isNotEmpty) b.write(modeLine);
    b.writeln('SIZE 60 mm, 40 mm');
    b.writeln('GAP 2 mm, 0 mm');
    b.writeln('DIRECTION 0');
    b.writeln('REFERENCE 0,0');
    b.writeln('CLS');
    if (logoCmds.isNotEmpty) b.write(logoCmds);

    // my controls top padding for all text lines (moved from 20 -> 40 for left padding effect)
    const int my = 40;

    // barcodeY controls centering for ONLY barcode & barcode number
    // Height is 320 dots; centering a ~100-dot barcode line places it around Y = 110
    const int barcodeY = 110;

    final bool sh = shopName.isNotEmpty;

    // 1. SHOP NAME — Font "3"
    if (sh) {
      final s =
          shopName.length > 22 ? '${shopName.substring(0, 21)}>' : shopName;
      b.writeln('TEXT 450,$my,"3",90,1,1,"$s"');
    }

    // 2. PRODUCT NAME — Font "3" (wrapped, max 4 columns)
    const int nameSpacing = 38;
    const int nameMaxChars = 18;
    final nameCols = ((name.length + nameMaxChars - 1) ~/ nameMaxChars).clamp(1, 4);
    final wrapShift = (nameCols - 1) * nameSpacing;
    {
      for (final line in _wrapText90(
        text: name,
        maxChars: nameMaxChars,
        startX: sh ? 405 : 450,
        y: my,
        font: '3',
        rotation: 90,
        xMultiplier: 1,
        yMultiplier: 1,
        spacing: nameSpacing,
      )) {
        b.writeln(line);
      }
    }

    // 3. BARCODE — Centered vertically at barcodeY = 110, shifted left if name wraps
    {
      final int bcX = (sh ? 335 : 380) - wrapShift;
      b.writeln('BARCODE $bcX,$barcodeY,"128",45,1,90,2,2,"$barcode"');
    }

    // 4. SKU NUMBER — Font "2"
    if (showSku && sku.isNotEmpty) {
      final int skuX = (sh ? 230 : 275) - wrapShift;
      final s = sku.length > 26 ? '${sku.substring(0, 25)}>' : sku;
      b.writeln('TEXT $skuX,$my,"2",90,1,1,"SKU: $s"');
    }

    // 5. MRP — Font "2"
    if (showPrice) {
      final int mrpX = (sh ? 190 : 235) - wrapShift;
      b.writeln(
          'TEXT $mrpX,$my,"2",90,1,1,"MRP: Rs. ${price.toStringAsFixed(2)}"');
    }

    // 6. DETAILS — Font "2" (Max 2 lines)
    {
      int x = (sh ? 150 : 195) - wrapShift;
      int c = 0;
      for (final e in details.entries) {
        if (c >= 2) break;
        if (e.key.trim().isEmpty) continue;
        final line = '${e.key}: ${e.value}';
        final s = line.length > 26 ? '${line.substring(0, 25)}>' : line;
        b.writeln('TEXT $x,$my,"2",90,1,1,"$s"');
        x -= 38;
        c++;
      }
    }

    b.writeln('PRINT $n,1');
    return b.toString();
  }

  // ── Transport ─────────────────────────────────────────────────────────────

  static Future<void> _sendToConnection(
      PrinterConnection connection, String tspl) async {
    switch (connection) {
      case TcpConnection(:final ip, :final port):
        await _sendTcp(ip, port, tspl);
      case UsbConnection(:final path):
        if (Platform.isLinux) {
          await _sendLinuxUsb(path, tspl);
        } else if (Platform.isWindows) {
          await _sendWindowsUsb(path, tspl);
        } else {
          throw UnsupportedError(
              'USB label printing not supported on ${Platform.operatingSystem}');
        }
    }
  }

  static Future<void> _sendTcp(String ip, int port, String tspl) async {
    final socket =
        await Socket.connect(ip, port, timeout: const Duration(seconds: 5));
    socket.write(tspl);
    await socket.flush();
    await socket.close();
  }

  static Future<void> _sendLinuxUsb(String path, String tspl) async {
    if (!path.startsWith('/')) {
      await _sendCups(path, tspl);
      return;
    }
    try {
      final sink = File(path).openWrite(mode: FileMode.writeOnlyAppend);
      sink.write(tspl);
      await sink.flush();
      await sink.close();
    } on FileSystemException catch (e) {
      if (e.osError?.errorCode == 13) {
        throw Exception(
          'Permission denied on $path\n'
          'Fix: sudo usermod -aG lp \$USER  (then log out and back in)\n'
          'Or register the printer in CUPS and it will be used automatically.',
        );
      }
      rethrow;
    }
  }

  static Future<void> _sendCups(String queueName, String tspl) async {
    final tempPath =
        '${Directory.systemTemp.path}/pl_${DateTime.now().millisecondsSinceEpoch}.tspl';
    await File(tempPath).writeAsString(tspl);
    try {
      final result =
          await Process.run('lp', ['-d', queueName, '-o', 'raw', tempPath]);
      if (result.exitCode != 0) {
        throw Exception('lp failed (${result.exitCode}): ${result.stderr}');
      }
    } finally {
      try {
        await File(tempPath).delete();
      } catch (_) {}
    }
  }

  static Future<void> _sendWindowsUsb(String printerName, String tspl) async {
    final log = PrinterDiscovery.instance.addLog;
    final ts = DateTime.now().millisecondsSinceEpoch;
    final tmpBin = '${Directory.systemTemp.path}\\pl_$ts.bin';
    final tmpPs = '${Directory.systemTemp.path}\\pl_$ts.ps1';
    log('Win print: "$printerName" ${tspl.length} chars → $tmpBin');
    await File(tmpBin).writeAsString(tspl);
    final safeName = printerName.replaceAll("'", "''");
    final safeBin = tmpBin.replaceAll("'", "''");
    await File(tmpPs).writeAsString(_winSpoolerScript(safeName, safeBin));
    try {
      final r = await Process.run('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        tmpPs,
      ]);
      final out = (r.stdout as String).trim();
      final err = (r.stderr as String).trim();
      log('Win print: PS exit=${r.exitCode}'
          '${out.isNotEmpty ? ' stdout="$out"' : ''}'
          '${err.isNotEmpty ? ': $err' : ''}');
      if (r.exitCode != 0) {
        throw Exception('Windows print failed (exit ${r.exitCode})'
            '${err.isNotEmpty ? ': $err' : ''}');
      }
    } finally {
      for (final p in [tmpBin, tmpPs]) {
        try {
          await File(p).delete();
        } catch (_) {}
      }
    }
  }

  static String _winSpoolerScript(String printerName, String binPath) => '''
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class PL {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public class DI {
    [MarshalAs(UnmanagedType.LPStr)] public string n;
    [MarshalAs(UnmanagedType.LPStr)] public string o;
    [MarshalAs(UnmanagedType.LPStr)] public string t;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterA", CharSet = CharSet.Ansi)]
  public static extern bool Open(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", EntryPoint = "ClosePrinter")]
  public static extern bool Close(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterA", CharSet = CharSet.Ansi)]
  public static extern bool StartDoc(IntPtr h, int l, [In, MarshalAs(UnmanagedType.LPStruct)] DI di);
  [DllImport("winspool.drv", EntryPoint = "EndDocPrinter")]
  public static extern bool EndDoc(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartPagePrinter")]
  public static extern bool StartPage(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "EndPagePrinter")]
  public static extern bool EndPage(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "WritePrinter")]
  public static extern bool Write(IntPtr h, byte[] b, int n, out int w);
}
'@
\$ErrorActionPreference = 'Stop'
\$b = [IO.File]::ReadAllBytes('$binPath')
\$h = [IntPtr]::Zero
if (-not [PL]::Open('$printerName', [ref]\$h, [IntPtr]::Zero)) { throw "OpenPrinter('$printerName') failed" }
\$d = New-Object PL+DI; \$d.n = 'PL'; \$d.t = 'RAW'
[PL]::StartDoc(\$h, 1, \$d) | Out-Null
[PL]::StartPage(\$h) | Out-Null
\$w = 0; [PL]::Write(\$h, \$b, \$b.Length, [ref]\$w) | Out-Null
[PL]::EndPage(\$h) | Out-Null; [PL]::EndDoc(\$h) | Out-Null; [PL]::Close(\$h) | Out-Null
''';
}
