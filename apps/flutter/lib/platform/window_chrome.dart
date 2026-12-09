import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// The desktop window's own title bar.
///
/// On macOS the content runs under a transparent, unified title bar
/// (`MainFlutterWindow.swift`): the traffic lights float over the top-left
/// corner, and page headers act as the title bar, so they drag and zoom the
/// window. Other platforms keep their native title bar and nothing here
/// applies to them.
class WindowChrome extends ChangeNotifier {
  WindowChrome._();

  static final WindowChrome instance = WindowChrome._();

  static const _channel = MethodChannel('stationary/window');

  /// Width the traffic lights take at the window's leading edge, including
  /// the gap before the first header control.
  static const double trafficLightsWidth = 84;

  bool get drawsTitleBar =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.macOS;

  bool _isFullScreen = false;

  /// Leading space a header at the window's left edge leaves for the traffic
  /// lights. Zero in full screen, where macOS hides them.
  double get leadingInset =>
      drawsTitleBar && !_isFullScreen ? trafficLightsWidth : 0;

  Future<void> init() async {
    if (!drawsTitleBar) return;
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'fullScreenChanged') {
        _isFullScreen = call.arguments == true;
        notifyListeners();
      }
    });
    _isFullScreen = await _channel.invokeMethod<bool>('isFullScreen') ?? false;
  }

  void startDrag() {
    if (drawsTitleBar) _channel.invokeMethod<void>('startDrag');
  }

  void titleBarDoubleClick() {
    if (drawsTitleBar) _channel.invokeMethod<void>('titleBarDoubleClick');
  }
}

/// Makes the empty parts of [child] behave like a native title bar: dragging
/// moves the window and a double click zooms it. Controls inside [child] keep
/// their own gestures, because the drag surface sits behind them.
class WindowDragArea extends StatelessWidget {
  final Widget child;

  const WindowDragArea({super.key, required this.child});

  @override
  Widget build(BuildContext context) {
    final chrome = WindowChrome.instance;
    if (!chrome.drawsTitleBar) return child;
    return Stack(
      fit: StackFit.passthrough,
      children: [
        Positioned.fill(
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onPanStart: (_) => chrome.startDrag(),
            onDoubleTap: chrome.titleBarDoubleClick,
          ),
        ),
        child,
      ],
    );
  }
}

/// Tells the headers below it whether they start at the window's leading
/// edge, where the traffic lights are. The workspace shell marks its page
/// area with `touchesLeadingEdge: false` while the sidebar holds the lights;
/// full-window routes inherit the default and leave room for them.
class WindowEdge extends InheritedWidget {
  final bool touchesLeadingEdge;

  const WindowEdge({
    super.key,
    required this.touchesLeadingEdge,
    required super.child,
  });

  /// Leading space a header in [context] leaves for the traffic lights.
  static double leadingInsetOf(BuildContext context) {
    context.dependOnInheritedWidgetOfExactType<WindowChromeScope>();
    final edge = context.dependOnInheritedWidgetOfExactType<WindowEdge>();
    if (edge != null && !edge.touchesLeadingEdge) return 0;
    return WindowChrome.instance.leadingInset;
  }

  @override
  bool updateShouldNotify(WindowEdge oldWidget) =>
      touchesLeadingEdge != oldWidget.touchesLeadingEdge;
}

/// Rebuilds the headers that depend on [WindowChrome] when the window enters
/// or leaves full screen. Sits above the app's navigator.
class WindowChromeScope extends InheritedNotifier<WindowChrome> {
  WindowChromeScope({super.key, required super.child})
    : super(notifier: WindowChrome.instance);
}
