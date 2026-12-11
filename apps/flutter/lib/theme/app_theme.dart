import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

enum AppThemeMode { light, dark, system }

/// Shared layout geometry, following `DESIGN.md` where a desktop window
/// and a phone agree, and the platform where they do not.
class AppLayout {
  /// Page headers and the sidebar header. 52 matches the macOS unified
  /// title bar the headers sit in.
  static const double topBarHeight = 52.0;
  static const double subBarHeight = 44.0;

  /// The navigation bar on a phone, under the status bar.
  static const double compactTopBarHeight = 48.0;
  static const double sidebarWidth = 240.0;
  static const double collapsedSidebarWidth = 72.0;
  static const double cardRadius = 12.0;
  static const double controlRadius = 8.0;
  static const double wideBreakpoint = 768.0;

  /// Below [wideBreakpoint]: one pane, bottom navigation, sheets.
  static bool isCompact(BuildContext context) =>
      MediaQuery.sizeOf(context).width < wideBreakpoint;

  /// Phones and tablets, where controls get touch-sized targets.
  static bool isTouch(BuildContext context) =>
      switch (Theme.of(context).platform) {
        TargetPlatform.iOS ||
        TargetPlatform.android ||
        TargetPlatform.fuchsia => true,
        _ => false,
      };
}

/// Text roles that repeat across pages.
class AppText {
  static TextStyle pageTitle(BuildContext context) => TextStyle(
    fontSize: 15,
    fontWeight: FontWeight.w600,
    letterSpacing: -0.2,
    color: Theme.of(context).colorScheme.onSurface,
  );

  /// Metadata under or beside a title: dates, sizes, counts.
  static TextStyle meta(BuildContext context) => TextStyle(
    fontSize: 12,
    fontFeatures: const [FontFeature.tabularFigures()],
    color: Theme.of(context).colorScheme.onSurfaceVariant,
  );

  /// A label above a group of rows or fields.
  static TextStyle sectionLabel(BuildContext context) => TextStyle(
    fontSize: 12,
    fontWeight: FontWeight.w500,
    color: Theme.of(context).colorScheme.onSurfaceVariant,
  );
}

class AppColors {
  static Brightness brightness(BuildContext context) =>
      Theme.of(context).brightness;

  static bool isDark(BuildContext context) =>
      brightness(context) == Brightness.dark;

  static ColorScheme _scheme(BuildContext context) =>
      Theme.of(context).colorScheme;

  static Color background(BuildContext context) => _scheme(context).surface;

  static Color groupedBackground(BuildContext context) =>
      _scheme(context).surfaceContainerLow;

  static Color secondaryBackground(BuildContext context) =>
      _scheme(context).surfaceContainer;

  static Color card(BuildContext context) =>
      _scheme(context).surfaceContainerLowest;

  static Color sidebar(BuildContext context) =>
      _scheme(context).surfaceContainerLow;

  static Color frostedSurface(BuildContext context) =>
      _scheme(context).surfaceContainerLow.withValues(alpha: 0.94);

  static Color label(BuildContext context) => _scheme(context).onSurface;

  static Color secondaryLabel(BuildContext context) =>
      _scheme(context).onSurfaceVariant;

  static Color tertiaryLabel(BuildContext context) =>
      _scheme(context).onSurfaceVariant.withValues(alpha: 0.72);

  static Color separator(BuildContext context) =>
      _scheme(context).outlineVariant;

  static Color fill(BuildContext context) => _scheme(context).surfaceContainer;

  static Color secondaryFill(BuildContext context) =>
      _scheme(context).surfaceContainerLow;

  /// The active sidebar item: a raised card in light mode, a lighter fill
  /// in dark mode, where the page surface is darker than the sidebar.
  static Color selectedNavFill(BuildContext context) => isDark(context)
      ? _scheme(context).surfaceContainerHighest
      : _scheme(context).surface;

  static Color hoverFill(BuildContext context) =>
      _scheme(context).onSurface.withValues(alpha: 0.05);

  static Color imageOutline(BuildContext context) =>
      _scheme(context).outlineVariant.withValues(alpha: 0.75);

  static Color primary(BuildContext context) => _scheme(context).primary;

  static Color destructive(BuildContext context) => _scheme(context).error;

  static Color success(BuildContext context) =>
      isDark(context) ? const Color(0xFF4ADE80) : const Color(0xFF16A34A);

  static Color warning(BuildContext context) =>
      isDark(context) ? const Color(0xFFFBBF24) : const Color(0xFFD97706);

  static Color info(BuildContext context) => _scheme(context).tertiary;

  static Color purple(BuildContext context) =>
      isDark(context) ? const Color(0xFFC084FC) : const Color(0xFF9333EA);

  static Color indigo(BuildContext context) =>
      isDark(context) ? const Color(0xFF818CF8) : const Color(0xFF4F46E5);

  static Color platformColor(String? platform, BuildContext context) {
    switch (platform?.toUpperCase()) {
      case 'XHS':
        return destructive(context);
      case 'BILIBILI':
        return isDark(context)
            ? const Color(0xFFF472B6)
            : const Color(0xFFDB2777);
      case 'TIKTOK':
        return isDark(context)
            ? const Color(0xFF2DD4BF)
            : const Color(0xFF0D9488);
      case 'YOUTUBE':
        return destructive(context);
      case 'INSTAGRAM':
        return purple(context);
      case 'DOUYIN':
      case 'X':
        return label(context);
      default:
        return secondaryLabel(context);
    }
  }
}

class TagColorUtils {
  /// Parses `#RRGGBB`, `#RGB`, or `oklch(L C H)` CSS colors into a Flutter [Color].
  static Color? parseCssColor(String? input) {
    if (input == null) return null;
    final trimmed = input.trim();
    if (trimmed.isEmpty) return null;

    if (trimmed.startsWith('#')) {
      final hex = trimmed.substring(1);
      if (hex.length == 3) {
        final r = int.tryParse(hex[0] * 2, radix: 16);
        final g = int.tryParse(hex[1] * 2, radix: 16);
        final b = int.tryParse(hex[2] * 2, radix: 16);
        if (r != null && g != null && b != null) {
          return Color.fromARGB(255, r, g, b);
        }
      } else if (hex.length == 6) {
        final value = int.tryParse(hex, radix: 16);
        if (value != null) return Color(0xFF000000 | value);
      } else if (hex.length == 8) {
        final value = int.tryParse(hex, radix: 16);
        if (value != null) return Color(value);
      }
      return null;
    }

    final oklchMatch = RegExp(
      r'^oklch\(\s*([0-9.]+%?)\s+([0-9.]+)\s+([0-9.]+)',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (oklchMatch != null) {
      final rawL = oklchMatch.group(1)!;
      final l = rawL.endsWith('%')
          ? (double.tryParse(rawL.substring(0, rawL.length - 1)) ?? 0) / 100.0
          : (double.tryParse(rawL) ?? 0);
      final c = double.tryParse(oklchMatch.group(2)!) ?? 0;
      final hDeg = double.tryParse(oklchMatch.group(3)!) ?? 0;
      return _oklchToColor(l, c, hDeg);
    }

    return null;
  }

  static Color _oklchToColor(double l, double c, double hDeg) {
    final hRad = hDeg * math.pi / 180.0;
    final a = c * math.cos(hRad);
    final b = c * math.sin(hRad);

    final l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    final m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    final s_ = l - 0.0894841775 * a - 1.2914855480 * b;

    final l3 = l_ * l_ * l_;
    final m3 = m_ * m_ * m_;
    final s3 = s_ * s_ * s_;

    final linR = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    final linG = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    final linB = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;

    int toSrgb(double x) {
      final clamped = x.clamp(0.0, 1.0);
      final srgb = clamped <= 0.0031308
          ? 12.92 * clamped
          : 1.055 * math.pow(clamped, 1.0 / 2.4) - 0.055;
      return (srgb * 255).round().clamp(0, 255);
    }

    return Color.fromARGB(255, toSrgb(linR), toSrgb(linG), toSrgb(linB));
  }

  static Color readableTextColor(Color base, bool isDark) {
    final hsl = HSLColor.fromColor(base);
    if (isDark) {
      return hsl.withLightness(hsl.lightness.clamp(0.68, 0.88)).toColor();
    }
    return hsl.withLightness(hsl.lightness.clamp(0.24, 0.44)).toColor();
  }
}

ThemeData buildMaterialTheme(AppThemeMode mode, Brightness platformBrightness) {
  final effectiveBrightness = switch (mode) {
    AppThemeMode.light => Brightness.light,
    AppThemeMode.dark => Brightness.dark,
    AppThemeMode.system => platformBrightness,
  };
  final isDark = effectiveBrightness == Brightness.dark;
  final platform = defaultTargetPlatform;
  final isApple =
      platform == TargetPlatform.iOS || platform == TargetPlatform.macOS;
  final isTouch =
      platform == TargetPlatform.iOS || platform == TargetPlatform.android;
  // Desktop controls follow DESIGN.md's 32px floor; touch targets get 40.
  final controlHeight = isTouch ? 40.0 : 32.0;
  final controlShape = RoundedRectangleBorder(
    borderRadius: BorderRadius.circular(AppLayout.controlRadius),
  );
  const controlText = TextStyle(fontSize: 13, fontWeight: FontWeight.w500);

  final ColorScheme scheme = isDark
      ? const ColorScheme.dark(
          primary: Color(0xFFFAFAFA),
          onPrimary: Color(0xFF09090B),
          primaryContainer: Color(0xFF27272A),
          onPrimaryContainer: Color(0xFFFAFAFA),
          secondary: Color(0xFFA1A1AA),
          onSecondary: Color(0xFF09090B),
          secondaryContainer: Color(0xFF232329),
          onSecondaryContainer: Color(0xFFFAFAFA),
          tertiary: Color(0xFF60A5FA),
          onTertiary: Color(0xFF09090B),
          tertiaryContainer: Color(0xFF1E3A8A),
          onTertiaryContainer: Color(0xFFDBEAFE),
          error: Color(0xFFEF4444),
          onError: Color(0xFFFFFFFF),
          errorContainer: Color(0xFF450A0A),
          onErrorContainer: Color(0xFFFECACA),
          surface: Color(0xFF09090B),
          surfaceDim: Color(0xFF060608),
          surfaceBright: Color(0xFF18181C),
          surfaceContainerLowest: Color(0xFF060608),
          surfaceContainerLow: Color(0xFF111114),
          surfaceContainer: Color(0xFF18181C),
          surfaceContainerHigh: Color(0xFF202026),
          surfaceContainerHighest: Color(0xFF27272A),
          onSurface: Color(0xFFFAFAFA),
          onSurfaceVariant: Color(0xFFA1A1AA),
          outline: Color(0xFF3F3F46),
          outlineVariant: Color(0xFF27272A),
        )
      : const ColorScheme.light(
          primary: Color(0xFF18181B),
          onPrimary: Color(0xFFFFFFFF),
          primaryContainer: Color(0xFFE4E4E7),
          onPrimaryContainer: Color(0xFF18181B),
          secondary: Color(0xFF52525B),
          onSecondary: Color(0xFFFFFFFF),
          secondaryContainer: Color(0xFFF1F2F4),
          onSecondaryContainer: Color(0xFF18181B),
          tertiary: Color(0xFF2563EB),
          onTertiary: Color(0xFFFFFFFF),
          tertiaryContainer: Color(0xFFDBEAFE),
          onTertiaryContainer: Color(0xFF1E3A8A),
          error: Color(0xFFDC2626),
          onError: Color(0xFFFFFFFF),
          errorContainer: Color(0xFFFEE2E2),
          onErrorContainer: Color(0xFF7F1D1D),
          surface: Color(0xFFFFFFFF),
          surfaceDim: Color(0xFFF3F4F6),
          surfaceBright: Color(0xFFFFFFFF),
          surfaceContainerLowest: Color(0xFFFFFFFF),
          surfaceContainerLow: Color(0xFFF8F9FA),
          surfaceContainer: Color(0xFFF3F4F6),
          surfaceContainerHigh: Color(0xFFECEEF1),
          surfaceContainerHighest: Color(0xFFE4E4E7),
          onSurface: Color(0xFF09090B),
          onSurfaceVariant: Color(0xFF6B7280),
          outline: Color(0xFFD4D4D8),
          outlineVariant: Color(0xFFE4E4E7),
        );

  return ThemeData(
    useMaterial3: true,
    brightness: effectiveBrightness,
    colorScheme: scheme,
    fontFamily: 'Inter',
    scaffoldBackgroundColor: scheme.surface,
    // Apple platforms highlight on press instead of drawing an ink ripple.
    splashFactory: isApple ? NoSplash.splashFactory : InkSparkle.splashFactory,
    visualDensity: isTouch ? VisualDensity.standard : VisualDensity.compact,
    tooltipTheme: TooltipThemeData(
      waitDuration: const Duration(milliseconds: 500),
      textStyle: TextStyle(fontSize: 12, color: scheme.surface),
      decoration: BoxDecoration(
        color: scheme.onSurface.withValues(alpha: 0.9),
        borderRadius: BorderRadius.circular(6),
      ),
    ),
    scrollbarTheme: ScrollbarThemeData(
      thickness: const WidgetStatePropertyAll(6),
      radius: const Radius.circular(3),
      thumbColor: WidgetStatePropertyAll(
        scheme.onSurface.withValues(alpha: 0.22),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        minimumSize: Size.square(controlHeight),
        fixedSize: Size.square(controlHeight),
        padding: EdgeInsets.zero,
        iconSize: 17,
        foregroundColor: scheme.onSurfaceVariant,
        shape: controlShape,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
    ),
    dividerColor: scheme.outlineVariant,
    dividerTheme: DividerThemeData(
      color: scheme.outlineVariant,
      thickness: 1,
      space: 1,
    ),
    appBarTheme: AppBarTheme(
      elevation: 0,
      scrolledUnderElevation: 0,
      backgroundColor: scheme.surface,
      foregroundColor: scheme.onSurface,
      surfaceTintColor: Colors.transparent,
      titleTextStyle: TextStyle(
        fontSize: 16,
        fontWeight: FontWeight.w600,
        color: scheme.onSurface,
      ),
    ),
    cardTheme: CardThemeData(
      elevation: 0,
      color: scheme.surfaceContainerLowest,
      surfaceTintColor: Colors.transparent,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    dialogTheme: DialogThemeData(
      elevation: 0,
      backgroundColor: scheme.surface,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      showDragHandle: true,
      backgroundColor: scheme.surface,
      surfaceTintColor: Colors.transparent,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
    ),
    searchBarTheme: SearchBarThemeData(
      elevation: const WidgetStatePropertyAll(0),
      backgroundColor: WidgetStatePropertyAll(scheme.surfaceContainer),
      surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
      shape: WidgetStatePropertyAll(
        RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: scheme.surfaceContainerLow,
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: scheme.outlineVariant),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: scheme.outlineVariant),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: scheme.tertiary, width: 1.5),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: scheme.error),
      ),
      focusedErrorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: scheme.error, width: 1.5),
      ),
      labelStyle: TextStyle(fontSize: 13.5, color: scheme.onSurfaceVariant),
      hintStyle: TextStyle(
        fontSize: 13.5,
        color: scheme.onSurfaceVariant.withValues(alpha: 0.72),
      ),
    ),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: ButtonStyle(
        visualDensity: VisualDensity.compact,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        textStyle: const WidgetStatePropertyAll(controlText),
        backgroundColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return scheme.secondaryContainer;
          }
          return Colors.transparent;
        }),
        foregroundColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return scheme.onSurface;
          }
          return scheme.onSurfaceVariant;
        }),
        side: WidgetStatePropertyAll(BorderSide(color: scheme.outlineVariant)),
        shape: WidgetStatePropertyAll(
          RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(AppLayout.controlRadius),
          ),
        ),
      ),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: scheme.surfaceContainer,
      selectedColor: scheme.secondaryContainer,
      side: BorderSide(color: scheme.outlineVariant),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      labelStyle: TextStyle(fontSize: 12.5, color: scheme.onSurface),
    ),
    popupMenuTheme: PopupMenuThemeData(
      elevation: 2,
      color: scheme.surface,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    menuTheme: MenuThemeData(
      style: MenuStyle(
        backgroundColor: WidgetStatePropertyAll(scheme.surface),
        surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
        elevation: const WidgetStatePropertyAll(2),
        shape: WidgetStatePropertyAll(
          RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
            side: BorderSide(color: scheme.outlineVariant),
          ),
        ),
      ),
    ),
    navigationRailTheme: NavigationRailThemeData(
      backgroundColor: scheme.surfaceContainerLow,
      indicatorColor: scheme.secondaryContainer,
      selectedIconTheme: IconThemeData(color: scheme.onSurface),
      unselectedIconTheme: IconThemeData(color: scheme.onSurfaceVariant),
      selectedLabelTextStyle: TextStyle(
        fontSize: 11.5,
        fontWeight: FontWeight.w600,
        color: scheme.onSurface,
      ),
      unselectedLabelTextStyle: TextStyle(
        fontSize: 11.5,
        fontWeight: FontWeight.w500,
        color: scheme.onSurfaceVariant,
      ),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: scheme.surfaceContainerLow,
      indicatorColor: scheme.secondaryContainer,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      height: 64,
      labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
      iconTheme: WidgetStateProperty.resolveWith((states) {
        return IconThemeData(
          size: 20,
          color: states.contains(WidgetState.selected)
              ? scheme.onSurface
              : scheme.onSurfaceVariant,
        );
      }),
      labelTextStyle: WidgetStateProperty.resolveWith((states) {
        return TextStyle(
          fontSize: 11.5,
          fontWeight: states.contains(WidgetState.selected)
              ? FontWeight.w600
              : FontWeight.w500,
          color: states.contains(WidgetState.selected)
              ? scheme.onSurface
              : scheme.onSurfaceVariant,
        );
      }),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      elevation: 2,
      backgroundColor: scheme.surfaceContainerHigh,
      contentTextStyle: TextStyle(color: scheme.onSurface, fontSize: 13.5),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: Size(0, controlHeight),
        padding: const EdgeInsets.symmetric(horizontal: 12),
        textStyle: controlText,
        shape: controlShape,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: Size(0, controlHeight),
        padding: const EdgeInsets.symmetric(horizontal: 12),
        textStyle: controlText,
        foregroundColor: scheme.onSurface,
        side: BorderSide(color: scheme.outline),
        shape: controlShape,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        minimumSize: Size(0, controlHeight),
        padding: const EdgeInsets.symmetric(horizontal: 10),
        textStyle: controlText,
        foregroundColor: scheme.onSurface,
        shape: controlShape,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
    ),
  );
}
