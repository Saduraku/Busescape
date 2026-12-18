package io.github.saduraku.gridlockdepot;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.util.Arrays;
import java.util.Locale;

/**
 * Single-activity WebView wrapper for Gridlock Depot.
 *
 * <p>Loads the bundled web build from {@code file:///android_asset/www/index.html}
 * (copied there by {@code npm run android:sync}), runs it fullscreen and immersive,
 * and bridges a few platform features to the page:
 * <ul>
 *   <li>{@code window.GDNative.vibrate(ms)}: haptics (JavaScript interface).</li>
 *   <li>{@code window.gdBack()}: asked first on Back; when it does not return
 *       {@code true} the activity finishes.</li>
 *   <li>{@code window.gdPause()} / {@code window.gdResume()}: lifecycle.</li>
 *   <li>CSS variables {@code --sat --sab --sal --sar}: safe-area insets in CSS px,
 *       set on {@code document.documentElement} after load and on every change.</li>
 * </ul>
 *
 * <p>Platform-only (no AndroidX); every API newer than minSdk 24 is behind an
 * SDK_INT check and lives in a nested helper class so that older runtimes never
 * have to resolve it.
 */
public final class MainActivity extends Activity {

    private static final String TAG = "GridlockDepot";
    private static final String START_URL = "file:///android_asset/www/index.html";
    private static final String ASSET_PREFIX = "file:///android_asset/";
    private static final int BACKGROUND = 0xFF1F2A36;

    /** Renderer crashes closer together than this end the activity instead of looping. */
    private static final long CRASH_LOOP_MS = 10_000L;
    private static long lastRendererCrash;

    private WebView webView;

    /** True between onPageFinished and the next navigation (gdBack etc. are defined). */
    private boolean pageReady;
    /** True once the current document is committed, so CSS variables can be set on it. */
    private boolean documentReady;
    /** True while the activity is in the resumed state. */
    private boolean resumed;
    /** Last insets pushed to the page, in CSS px: top, bottom, left, right. */
    private final int[] cssInsets = {-1, -1, -1, -1};
    /** Back-callback registration on API 33+ (an OnBackInvokedCallback); null elsewhere. */
    private Object backCallback;

    // ------------------------------------------------------------------ lifecycle

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 28) {
            Api28.layoutIntoCutout(window);
        }

        try {
            if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                WebView.setWebContentsDebuggingEnabled(true); // chrome://inspect
            }
            webView = createWebView();
        } catch (RuntimeException e) {
            // No usable WebView provider (disabled, or mid-update). Explain instead of crashing.
            Log.e(TAG, "Cannot create WebView", e);
            showFatal("Gridlock Depot needs Android System WebView.\n\n"
                    + "Please install, enable or update it (Play Store or Settings > Apps), "
                    + "then open the game again.");
            return;
        }
        setContentView(webView, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        enterImmersive();

        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = Api33.registerBack(this);
        }

        // Always start fresh: the game keeps its own progress in localStorage, and
        // configuration changes are handled in place (see configChanges in the manifest).
        webView.loadUrl(START_URL);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        enterImmersive();
        if (webView != null) {
            webView.resumeTimers();
            webView.onResume();
            callJs("window.gdResume&&window.gdResume()");
            webView.requestApplyInsets();
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        if (webView != null) {
            final WebView view = webView;
            // Let the game pause/save first, then throttle the page. pauseTimers() is
            // global to all WebViews, so only apply it if we are still paused by the
            // time the page has run its handler.
            view.evaluateJavascript(
                    "(function(){try{window.gdPause&&window.gdPause();}catch(e){}return 1;})()",
                    value -> {
                        if (!resumed && webView == view) {
                            view.pauseTimers();
                        }
                    });
            view.onPause();
        }
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            enterImmersive();
        }
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            Api33.unregisterBack(this, backCallback);
            backCallback = null;
        }
        destroyWebView();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ back

    /** API 24-32 (and 33+ if the platform ever falls back to it). */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    /** Ask the game first; finish unless it reports that it handled Back. */
    void handleBack() {
        if (webView == null || !pageReady) {
            finish();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{return !!(window.gdBack&&window.gdBack()===true);}catch(e){return false;}})()",
                value -> {
                    if (!"true".equals(value) && !isFinishing()) {
                        finish();
                    }
                });
    }

    // ------------------------------------------------------------------ WebView

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private WebView createWebView() {
        WebView view = new WebView(this);
        view.setBackgroundColor(BACKGROUND);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);
        view.setHapticFeedbackEnabled(false);
        // Swallow long-press so the system never starts text selection or a context
        // menu over the canvas; touch events still reach the page normally.
        view.setOnLongClickListener(v -> true);
        view.setFocusable(true);
        view.setFocusableInTouchMode(true);

        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);           // localStorage: progress and settings
        s.setAllowFileAccess(true);           // the page itself is a file:// asset
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        if (Build.VERSION.SDK_INT >= 26) {
            Api26.disableSafeBrowsing(s);
        }

        view.addJavascriptInterface(new NativeBridge(getApplicationContext()), "GDNative");
        view.setWebViewClient(new GameClient());
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    Log.e(TAG, m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                } else {
                    Log.d(TAG, m.message());
                }
                return true;
            }
        });
        view.setOnApplyWindowInsetsListener((v, insets) -> {
            pushInsets(insets);
            return v.onApplyWindowInsets(insets);
        });
        return view;
    }

    private void showFatal(String message) {
        TextView text = new TextView(this);
        text.setText(message);
        text.setTextColor(0xFFFFFFFF);
        text.setTextSize(18f);
        text.setGravity(Gravity.CENTER);
        int pad = Math.round(32 * getResources().getDisplayMetrics().density);
        text.setPadding(pad, pad, pad, pad);
        text.setBackgroundColor(BACKGROUND);
        setContentView(text);
    }

    private void destroyWebView() {
        WebView view = webView;
        webView = null;
        pageReady = false;
        documentReady = false;
        if (view == null) {
            return;
        }
        ViewGroup parent = (ViewGroup) view.getParent();
        if (parent != null) {
            parent.removeView(view);
        }
        view.stopLoading();
        view.setWebChromeClient(null);
        view.setWebViewClient(new WebViewClient());
        view.removeJavascriptInterface("GDNative");
        view.destroy();
    }

    private final class GameClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handleNavigation(request.getUrl());
        }

        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return handleNavigation(Uri.parse(url));
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            pageReady = false;
            documentReady = false;
            // New document: whatever was pushed to the previous one must be sent again.
            Arrays.fill(cssInsets, -1);
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            // Earliest point the new document can take the inset variables (before first paint).
            documentReady = true;
            sendCurrentInsets(view);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = true;
            documentReady = true;
            sendCurrentInsets(view);
        }

        @Override
        @TargetApi(26)
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // The renderer crashed or was killed to reclaim memory. The WebView is
            // unusable now; rebuild the activity instead of letting the app crash.
            Log.e(TAG, "WebView renderer gone (crashed=" + detail.didCrash() + ")");
            if (view == webView) {
                destroyWebView();
                long now = SystemClock.elapsedRealtime();
                boolean looping = lastRendererCrash != 0 && now - lastRendererCrash < CRASH_LOOP_MS;
                lastRendererCrash = now;
                if (looping) {
                    finish();
                } else {
                    recreate();
                }
            }
            return true;
        }
    }

    /** Sends the current insets to the document now (deduplicated) and asks for a fresh pass. */
    private void sendCurrentInsets(WebView view) {
        WindowInsets current = view.getRootWindowInsets();
        if (current != null) {
            pushInsets(current);
        }
        view.requestApplyInsets();
    }

    /** Only the bundled page may load inside the app; anything else opens externally. */
    private boolean handleNavigation(Uri uri) {
        if (uri == null) {
            return true;
        }
        String url = uri.toString();
        if (url.startsWith(ASSET_PREFIX)) {
            return false;
        }
        String scheme = uri.getScheme();
        if ("http".equals(scheme) || "https".equals(scheme) || "mailto".equals(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri)
                        .addCategory(Intent.CATEGORY_BROWSABLE)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (ActivityNotFoundException e) {
                Log.w(TAG, "No app to open " + url);
            }
        }
        return true;
    }

    private void callJs(String script) {
        if (webView != null && pageReady) {
            webView.evaluateJavascript("(function(){try{" + script + ";}catch(e){}})()", null);
        }
    }

    // ------------------------------------------------------------------ immersive + insets

    private void enterImmersive() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            Api30.hideSystemBars(window);
        } else {
            LegacyUi.hideSystemBars(window);
        }
    }

    /** Converts window insets to CSS px and sets --sat/--sab/--sal/--sar if they changed. */
    void pushInsets(WindowInsets insets) {
        if (insets == null) {
            return;
        }
        int top = 0, bottom = 0, left = 0, right = 0;
        if (Build.VERSION.SDK_INT >= 30) {
            int[] px = Api30.safeInsets(insets);
            top = px[0];
            bottom = px[1];
            left = px[2];
            right = px[3];
        } else if (Build.VERSION.SDK_INT >= 28) {
            // Immersive with LAYOUT_STABLE reports the (hidden) bars as system window
            // insets, so on API 28-29 only the display cutout matters.
            int[] px = Api28.cutoutInsets(insets);
            top = px[0];
            bottom = px[1];
            left = px[2];
            right = px[3];
        }
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) {
            density = 1f;
        }
        int[] css = {
                Math.round(top / density),
                Math.round(bottom / density),
                Math.round(left / density),
                Math.round(right / density),
        };
        if (!documentReady || webView == null) {
            return;
        }
        if (css[0] == cssInsets[0] && css[1] == cssInsets[1]
                && css[2] == cssInsets[2] && css[3] == cssInsets[3]) {
            return;
        }
        System.arraycopy(css, 0, cssInsets, 0, 4);
        String js = String.format(Locale.US,
                "(function(){var s=document.documentElement.style;"
                        + "s.setProperty('--sat','%dpx');s.setProperty('--sab','%dpx');"
                        + "s.setProperty('--sal','%dpx');s.setProperty('--sar','%dpx');"
                        + "try{window.dispatchEvent(new Event('resize'));}catch(e){}})()",
                css[0], css[1], css[2], css[3]);
        webView.evaluateJavascript(js, null);
    }

    // ------------------------------------------------------------------ JS bridge

    /** Exposed to the page as {@code window.GDNative}. Methods run on a binder thread. */
    static final class NativeBridge {
        private final Context context;

        NativeBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            int duration = Math.max(1, Math.min(ms, 1000));
            try {
                Vibrator vibrator;
                if (Build.VERSION.SDK_INT >= 31) {
                    vibrator = Api31.defaultVibrator(context);
                } else {
                    vibrator = LegacyVibrator.get(context);
                }
                if (vibrator == null || !vibrator.hasVibrator()) {
                    return;
                }
                if (Build.VERSION.SDK_INT >= 26) {
                    Api26.vibrate(vibrator, duration);
                } else {
                    LegacyVibrator.vibrate(vibrator, duration);
                }
            } catch (RuntimeException e) {
                Log.w(TAG, "vibrate failed", e);
            }
        }

        @JavascriptInterface
        public boolean hasVibrator() {
            try {
                Vibrator vibrator = Build.VERSION.SDK_INT >= 31
                        ? Api31.defaultVibrator(context)
                        : LegacyVibrator.get(context);
                return vibrator != null && vibrator.hasVibrator();
            } catch (RuntimeException e) {
                return false;
            }
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }

        /**
         * Durable mirror of the game's save. WebView localStorage is flushed to disk lazily,
         * so a save written just before the process is killed could be lost; SharedPreferences
         * commit() writes synchronously.
         */
        @JavascriptInterface
        public void backup(String json) {
            if (json == null || json.length() > 2_000_000) {
                return;
            }
            try {
                context.getSharedPreferences("gridlock_depot", Context.MODE_PRIVATE)
                        .edit()
                        .putString("save", json)
                        .commit();
            } catch (RuntimeException e) {
                Log.w(TAG, "backup failed", e);
            }
        }

        @JavascriptInterface
        public String restore() {
            try {
                return context.getSharedPreferences("gridlock_depot", Context.MODE_PRIVATE)
                        .getString("save", null);
            } catch (RuntimeException e) {
                return null;
            }
        }
    }

    // ------------------------------------------------------------------ API-level helpers
    // Each helper is only loaded (class-verified) when its SDK_INT guard passes.

    @SuppressWarnings("deprecation")
    private static final class LegacyUi {
        static void hideSystemBars(Window window) {
            window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @SuppressWarnings("deprecation")
    private static final class LegacyVibrator {
        static Vibrator get(Context context) {
            return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        }

        static void vibrate(Vibrator vibrator, int ms) {
            vibrator.vibrate(ms);
        }
    }

    @TargetApi(26)
    private static final class Api26 {
        static void vibrate(Vibrator vibrator, int ms) {
            vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
        }

        static void disableSafeBrowsing(WebSettings settings) {
            // Only local assets are ever loaded; skip the network lookups.
            settings.setSafeBrowsingEnabled(false);
        }
    }

    @TargetApi(28)
    private static final class Api28 {
        static void layoutIntoCutout(Window window) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        static int[] cutoutInsets(WindowInsets insets) {
            DisplayCutout cutout = insets.getDisplayCutout();
            if (cutout == null) {
                return new int[] {0, 0, 0, 0};
            }
            return new int[] {
                    cutout.getSafeInsetTop(), cutout.getSafeInsetBottom(),
                    cutout.getSafeInsetLeft(), cutout.getSafeInsetRight(),
            };
        }
    }

    @TargetApi(30)
    private static final class Api30 {
        @SuppressWarnings("deprecation") // no-op on API 35+, where edge-to-edge is enforced
        static void hideSystemBars(Window window) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller == null) {
                return;
            }
            controller.setSystemBarsBehavior(
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
        }

        /** Cutout plus any bars that are actually visible (e.g. in multi-window). */
        static int[] safeInsets(WindowInsets insets) {
            Insets i = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            return new int[] {i.top, i.bottom, i.left, i.right};
        }
    }

    @TargetApi(31)
    private static final class Api31 {
        static Vibrator defaultVibrator(Context context) {
            VibratorManager manager =
                    (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return manager == null ? null : manager.getDefaultVibrator();
        }
    }

    @TargetApi(33)
    private static final class Api33 {
        static Object registerBack(MainActivity activity) {
            OnBackInvokedCallback callback = activity::handleBack;
            activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            return callback;
        }

        static void unregisterBack(MainActivity activity, Object callback) {
            activity.getOnBackInvokedDispatcher()
                    .unregisterOnBackInvokedCallback((OnBackInvokedCallback) callback);
        }
    }
}
