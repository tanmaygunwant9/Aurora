using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Collections.Specialized;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Forms = System.Windows.Forms;

[assembly: AssemblyTitle("Aurora")]
[assembly: AssemblyVersion("5.8.0.0")]
namespace Prism
{
    internal static class AuroraApp
    {
        [STAThread]
        public static int Main(string[] args)
        {
            try
            {
                WebViewDependencies.Initialize();
                return Run(args);
            }
            catch (Exception error)
            {
                MessageBox.Show("Aurora could not start. " + error.Message, "Aurora");
                return 1;
            }
        }

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private static int Run(string[] args)
        {
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
#if VERIFY
            return PlaybackCheck.Run(app,args);
#else
            var launch = new LaunchWindow();
            launch.Closed += delegate {
                var window = new PlayerWindow(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AuroraPlayer","Cinema"));
                app.MainWindow = window;
                app.ShutdownMode = ShutdownMode.OnMainWindowClose;
                window.Show();
            };
            return app.Run(launch);
#endif
        }
    }

    internal sealed class PlayerWindow : Window
    {
        private readonly LocalTranscription transcription = new LocalTranscription();
        internal const string Origin = "https://aurora-player.example";
        private const uint UseImmersiveDarkMode = 20, BorderColor = 34, CaptionColor = 35, CaptionTextColor = 36;
        private const string SceneFramePrefix = "sceneDisplayFrame:";
        private static readonly Regex ArtworkPath = new Regex(@"^/artwork/([A-Za-z0-9_-]{11})\.jpg$");
        private static readonly HttpClient ArtworkHttp = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(7),
            MaxResponseContentBufferSize = 2 * 1024 * 1024
        };
        private static readonly HttpClient LyricsHttp = CreateLyricsClient();
        private static readonly SemaphoreSlim LyricsGate = new SemaphoreSlim(1);
        private static DateTime nextLyricsRequest;
        internal readonly WebView2 Web = new WebView2();
        private readonly AudioLoopback audio = new AudioLoopback();
        internal readonly DesktopGlow DesktopLight;
        private readonly IdleHeartbeat heartbeat = new IdleHeartbeat();
        private readonly DispatcherTimer timer = new DispatcherTimer(DispatcherPriority.Input) { Interval = PlaybackInterval };
        private readonly Forms.NotifyIcon trayIcon;
        private readonly Forms.ContextMenuStrip trayMenu;
        private readonly string profile;
        internal bool Full { get; private set; }
        internal double Level { get; private set; }
        internal bool HeartbeatPlaying { get { return heartbeat.IsPlaying; } }
        internal bool HasSceneDisplay { get { return sceneDisplay != null; } }
        internal WebView2 SceneWeb { get { return sceneDisplay == null ? null : sceneDisplay.Web; } }
        private CoreWebView2Environment webEnvironment;
        private SceneDisplay sceneDisplay;
        private bool closed, exiting, playing, studio, studioPanel, maximized, heartbeatEnabled;
        private long lastPlayerAudio, lastHeartbeatLightSync;
        private bool heartbeatLightActive;
        private static readonly TimeSpan IdleLightInterval = TimeSpan.FromMilliseconds(160);
        private static readonly TimeSpan PlaybackInterval = TimeSpan.FromMilliseconds(12);
        private long lastMediaKey;
        private string lastMediaCommand;
        private int previousKeys;
        private Rect videoBounds;
        private IntPtr handle;
        public PlayerWindow(string path)
        {
            profile=path;
            DesktopLight=new DesktopGlow(audio,heartbeat);
            Title="Aurora"; Width=Math.Min(1140,SystemParameters.WorkArea.Width);
            Height=Math.Min(750,SystemParameters.WorkArea.Height);MinWidth=660;MinHeight=445;
            WindowStartupLocation=WindowStartupLocation.CenterScreen;
            ResizeMode=ResizeMode.CanResize;
            Background=new SolidColorBrush(Color.FromRgb(8,11,19));
            Web.DefaultBackgroundColor=System.Drawing.Color.FromArgb(8,11,19);
            Content=Web;
            trayMenu = new Forms.ContextMenuStrip();
            trayMenu.Items.Add("Open Aurora", null, (sender, args) => RestoreFromTray());
            trayMenu.Items.Add("Quit Aurora", null, (sender, args) => ExitPlayer());
            trayIcon = new Forms.NotifyIcon {
                Text = "Aurora",
                Icon = System.Drawing.Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location)
                    ?? (System.Drawing.Icon)System.Drawing.SystemIcons.Application.Clone(),
                ContextMenuStrip = trayMenu
            };
            trayIcon.MouseDoubleClick += (sender, args) => {
                if (args.Button == Forms.MouseButtons.Left) RestoreFromTray();
            };
            SourceInitialized+=delegate {
                handle=new WindowInteropHelper(this).Handle;
                StyleTitleBar(handle);
                HwndSource.FromHwnd(handle).AddHook(HandleAppCommand);
            };
            Loaded+=InitializeOnLoad;
            timer.Tick+=delegate { Tick(); };
            Closed+=delegate {
                closed=true; transcription.Cancel(null); timer.Stop();
                if (sceneDisplay != null) sceneDisplay.Close();
                trayIcon.Visible=false;
                trayIcon.Icon.Dispose();
                trayIcon.Dispose();
                trayMenu.Dispose();
                DesktopLight.Dispose(); heartbeat.Dispose(); audio.Dispose(); Web.Dispose();
            };
        }

        private async void InitializeOnLoad(object sender, RoutedEventArgs args)
        {
            Loaded-=InitializeOnLoad;
            try { await Initialize(); }
            catch (WebView2RuntimeNotFoundException)
            {
                if (closed) return;
                RestoreFromTray();
                MessageBox.Show(this,"Aurora needs the Microsoft Edge WebView2 Runtime. Install it from Microsoft and reopen Aurora.","Aurora");
                ExitPlayer();
            }
            catch (Exception error)
            {
                if (closed) return;
                RestoreFromTray();
                MessageBox.Show(this,"Aurora could not open the player. "+error.Message,"Aurora");
                ExitPlayer();
            }
        }

        protected override void OnClosing(CancelEventArgs args)
        {
            base.OnClosing(args);
            if (args.Cancel || exiting) return;
            args.Cancel = true;
            Dispatcher.BeginInvoke(new Action(() => {
                if (closed || exiting || !IsVisible) return;
                trayIcon.Visible = true;
                if (sceneDisplay != null) sceneDisplay.Close();
                Hide();
            }));
        }

        internal void RestoreFromTray()
        {
            if (closed || exiting) return;
            if (!IsVisible) Show();
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
            trayIcon.Visible = false;
            Activate();
        }

        internal void ExitPlayer()
        {
            if (closed || exiting) return;
            exiting = true;
            Close();
        }

        internal static void StyleTitleBar(IntPtr handle)
        {
            if (SystemParameters.HighContrast) return;

            // DWM uses COLORREF (0x00BBGGRR) for caption and frame colors.
            int darkControls = 1, border = 0x241D22, caption = 0x0C0909, text = 0xEAE4E8;
            DwmSetWindowAttribute(handle, UseImmersiveDarkMode, ref darkControls, sizeof(int));
            DwmSetWindowAttribute(handle, BorderColor, ref border, sizeof(int));
            DwmSetWindowAttribute(handle, CaptionColor, ref caption, sizeof(int));
            DwmSetWindowAttribute(handle, CaptionTextColor, ref text, sizeof(int));
        }

        private async Task Initialize()
        {
            var options = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
            var env=webEnvironment=await CoreWebView2Environment.CreateAsync(null,profile,options);
            if (closed) return;
            await Web.EnsureCoreWebView2Async(env);
            if (closed) return;
            var browser=Web.CoreWebView2;
            browser.Settings.AreDefaultContextMenusEnabled=false;
            browser.Settings.AreBrowserAcceleratorKeysEnabled=false;
            browser.Settings.AreDevToolsEnabled=false;
            browser.Settings.AreHostObjectsAllowed=false;
            browser.Settings.IsStatusBarEnabled=false;
            browser.Settings.IsZoomControlEnabled=false;
            browser.AddWebResourceRequestedFilter(Origin+"/*",CoreWebView2WebResourceContext.All);
            browser.WebResourceRequested+=ServeUiResource;
            browser.NavigationStarting+=delegate(object s,CoreWebView2NavigationStartingEventArgs e) { e.Cancel=e.Uri!=Origin+"/"; };
            browser.NewWindowRequested+=delegate(object s,CoreWebView2NewWindowRequestedEventArgs e) { e.Handled=true; };
            browser.IsDocumentPlayingAudioChanged += delegate {
                if (playing && browser.IsDocumentPlayingAudio) MarkPlayerAudio(Stopwatch.GetTimestamp());
            };
            Web.PreviewKeyDown += ForwardMediaKey;
            browser.WebMessageReceived+=delegate(object s,CoreWebView2WebMessageReceivedEventArgs e) {
                if (e.Source!=Origin+"/") return;
                string message=e.TryGetWebMessageAsString();
                if (message=="fullscreen" || message=="windowed") SetPlaybackView(message=="fullscreen");
                if (message=="viewFull" || message=="viewWindow") SetFull(message=="viewFull");
                if (message=="home") EndPlayback();
                if (message=="studioOn" || message=="studioOff" || message=="studioBackground") {
                    studioPanel=message=="studioOn";
                    SetStudio(message!="studioOff");
                    if (!playing) UpdateHeartbeat(Stopwatch.GetTimestamp());
                }
                if (studioPanel && (message=="studioFull" || message=="studioWindow")) SetFull(message=="studioFull");
                if (message.StartsWith("desktopGlow:",StringComparison.Ordinal))
                    DesktopLight.Configure(message.Substring("desktopGlow:".Length));
                if (message=="desktopPlayerOn" || message=="desktopPlayerOff")
                    DesktopLight.PlayerOwns=message=="desktopPlayerOn";
                if (message=="openSceneDisplay" && playing) OpenSceneDisplay();
                if (message=="closeSceneDisplay" && sceneDisplay != null) sceneDisplay.Close();
                if (sceneDisplay != null && message.StartsWith(SceneFramePrefix, StringComparison.Ordinal) &&
                    message.Length - SceneFramePrefix.Length <= 8192)
                    sceneDisplay.SetFrame(message.Substring(SceneFramePrefix.Length));
                if (sceneDisplay != null && message.StartsWith("sceneDisplayTrack:", StringComparison.Ordinal) &&
                    message.Length <= 1024 * 1024)
                    sceneDisplay.SetTrack(message.Substring("sceneDisplayTrack:".Length));
                if (message=="heartbeatOn" || message=="heartbeatOff")
                {
                    heartbeatEnabled = message=="heartbeatOn";
                    UpdateHeartbeat(Stopwatch.GetTimestamp(), true);
                }
                const string beatPatternPrefix = "idleBeatPattern:";
                if (message.StartsWith(beatPatternPrefix, StringComparison.Ordinal) &&
                    heartbeat.SetPattern(message.Substring(beatPatternPrefix.Length)))
                    UpdateHeartbeat(Stopwatch.GetTimestamp(), true);
                const string eqPrefix = "idleEqualizer:";
                if (message.StartsWith(eqPrefix, StringComparison.Ordinal) &&
                    message.Length <= eqPrefix.Length + 32 &&
                    heartbeat.SetEqualizer(message.Substring(eqPrefix.Length)))
                    UpdateHeartbeat(Stopwatch.GetTimestamp(), true);
                int percent;
                if (message.StartsWith("heartbeatVolume:", StringComparison.Ordinal) &&
                    Int32.TryParse(message.Substring("heartbeatVolume:".Length), out percent))
                {
                    heartbeat.SetVolume(Math.Max(0, Math.Min(100, percent)));
                    UpdateHeartbeat(Stopwatch.GetTimestamp(), true);
                }
            };
            browser.Navigate(Origin+"/");
            Web.Focus();
        }

        private static HttpClient CreateLyricsClient()
        {
            var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
            {
                BaseAddress = new Uri("https://lrclib.net"),
                Timeout = TimeSpan.FromSeconds(8),
                MaxResponseContentBufferSize = 2 * 1024 * 1024
            };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("AuroraPlayer/5.6");
            return client;
        }

        private static string LyricsCatalogPath(Uri request)
        {
            if (request.AbsolutePath == "/lyrics/search")
            {
                NameValueCollection parameters = System.Web.HttpUtility.ParseQueryString(request.Query);
                string track = (parameters["track"] ?? "").Trim();
                if (track.Length > 0 && track.Length <= 120)
                {
                    string artist = (parameters["artist"] ?? "").Trim();
                    return "/api/search?track_name=" + Uri.EscapeDataString(track) +
                        (artist.Length > 0 && artist.Length <= 120 ? "&artist_name=" + Uri.EscapeDataString(artist) : "");
                }
            }
            var match = Regex.Match(request.AbsolutePath, @"^/lyrics/record/([1-9][0-9]{0,9})$");
            return match.Success ? "/api/get/" + match.Groups[1].Value : null;
        }
        private async void RespondToCatalog(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs request, Func<Task<string>> fetch)
        {
            using (var deferral = request.GetDeferral())
            {
                string json = null;
                int status = 200;
                try { json = await fetch(); if (json == null) status = 404; }
                catch (HttpRequestException) { status = 503; }
                catch (TaskCanceledException) { status = 503; }
                catch (ArgumentException) { status = 503; }
                if (!closed)
                    request.Response = environment.CreateWebResourceResponse(json == null ? null :
                        new MemoryStream(System.Text.Encoding.UTF8.GetBytes(json)), status,
                        status == 200 ? "OK" : "Catalog unavailable",
                        "Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store");
            }
        }

        private async void RespondToLyrics(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs request, string path)
        {
            using (var deferral = request.GetDeferral())
            {
                byte[] data = null;
                int status = 503;
                if (await LyricsGate.WaitAsync(4000))
                {
                    try
                    {
                        if (nextLyricsRequest > DateTime.UtcNow)
                        {
                            TimeSpan delay = nextLyricsRequest - DateTime.UtcNow;
                            if (delay > TimeSpan.Zero && delay <= TimeSpan.FromSeconds(1))
                                await Task.Delay(delay + TimeSpan.FromMilliseconds(10));
                        }
                        if (nextLyricsRequest <= DateTime.UtcNow && !closed)
                        {
                            using (var result = await LyricsHttp.GetAsync(path))
                            {
                                status = (int)result.StatusCode;
                                if (result.IsSuccessStatusCode) data = await result.Content.ReadAsByteArrayAsync();
                                var retry = result.Headers.RetryAfter;
                                if (retry != null)
                                    nextLyricsRequest = retry.Date.HasValue ? retry.Date.Value.UtcDateTime :
                                        DateTime.UtcNow + (retry.Delta ?? TimeSpan.FromSeconds(1));
                                else nextLyricsRequest = DateTime.UtcNow.AddMilliseconds(status == 429 ? 30000 : 270);
                            }
                        }
                    }
                    catch (HttpRequestException) { status = 503; }
                    catch (TaskCanceledException) { status = 503; }
                    finally { LyricsGate.Release(); }
                }
                if (!closed)
                {
                    request.Response = environment.CreateWebResourceResponse(
                        data == null ? null : new MemoryStream(data), status,
                        status == 200 ? "OK" : status == 404 ? "Not Found" : "Lyrics lookup failed",
                        "Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store");
                }
            }
        }
        private async void RespondToArtwork(CoreWebView2Environment env, CoreWebView2WebResourceRequestedEventArgs request, string id)
        {
            using (var deferral = request.GetDeferral())
            {
                byte[] bytes = await FetchArtwork(id);
                if (!closed)
                    request.Response = env.CreateWebResourceResponse(bytes == null ? null : new MemoryStream(bytes),
                        bytes == null ? 404 : 200, bytes == null ? "Not found" : "OK",
                        "Content-Type: image/jpeg\r\nCache-Control: private, max-age=3600");
            }
        }
        private static async Task<byte[]> FetchArtwork(string videoId)
        {
            try { return await ArtworkHttp.GetByteArrayAsync("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"); }
            catch (HttpRequestException) { return null; }
            catch (TaskCanceledException) { return null; }
        }

        private void ServeUiResource(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            var env=webEnvironment;
            var uri = new Uri(e.Request.Uri);
            var path = uri.AbsolutePath;
            string resource = null, type="text/plain";
            switch (path) {
                case "/": case "/display": resource="Player.html"; type="text/html; charset=utf-8"; break;
                case "/eclipse.png": resource="eclipse.png"; type="image/png"; break;
                case "/rain.png": resource="rain.png"; type="image/png"; break;
                case "/effects.css": resource="effects.css"; type="text/css"; break;
                case "/effects.js": resource="effects.js"; type="application/javascript"; break;
                case "/fields.js": resource="fields.js"; type="application/javascript"; break;
                case "/visuals.js": resource="visuals.js"; type="application/javascript"; break;
                case "/glow.js": resource="glow.js"; type="application/javascript"; break;
                case "/player.js": resource="player.js"; type="application/javascript"; break;
                case "/extras.js": resource="extras.js"; type="application/javascript"; break;
                case "/extras.css": resource="extras.css"; type="text/css"; break;
                case "/transcription.js": resource="transcription.js"; type="application/javascript"; break;
                case "/alignment.js": resource="alignment.js"; type="application/javascript"; break;
                case "/alignment-worker.js": resource="alignment-worker.js"; type="application/javascript"; break;
                case "/lyrics.js": resource="lyrics.js"; type="application/javascript"; break;
                case "/catalog.js": resource="catalog.js"; type="application/javascript"; break;
                case "/director.js": resource="director.js"; type="application/javascript"; break;
                case "/scenes.js": resource="scenes.js"; type="application/javascript"; break;
                case "/display.js": resource="display.js"; type="application/javascript"; break;
                case "/equalizer.js": resource="equalizer.js"; type="application/javascript"; break;
                case "/scenes.css": resource="scenes.css"; type="text/css"; break;
            }
            var artwork = ArtworkPath.Match(path);
            if (artwork.Success)
            {
                RespondToArtwork(env, e, artwork.Groups[1].Value);
                return;
            }
            if (path == "/catalog/alignment-audio" && e.Request.Method == "GET")
            {
                var id = System.Web.HttpUtility.ParseQueryString(uri.Query)["id"] ?? "";
                if (Regex.IsMatch(id, @"\A[A-Za-z0-9_-]{11}\z") && AlignmentAudio.Available)
                {
                    RespondToAlignmentAudio(env, e, id);
                    return;
                }
            }
            if (path == "/catalog/transcription") {
                if (e.Request.Method == "HEAD") {
                    e.Response=env.CreateWebResourceResponse(null, transcription.Available ? 200 : 404, transcription.Available ? "OK" : "Unavailable","Cache-Control: no-store");
                    return;
                }
                var headers=e.Request.Headers;
                string job=headers.Contains("X-Aurora-Job") ? headers.GetHeader("X-Aurora-Job") : "";
                LocalTranscription.Trace("Transcription request " + e.Request.Method + ", has job ID = " + (job.Length>0));
                Guid jobId;
                if (Guid.TryParseExact(job,"D",out jobId)) {
                    if (e.Request.Method == "DELETE") {
                        transcription.Cancel(job);
                        e.Response=env.CreateWebResourceResponse(null,204,"No Content","Cache-Control: no-store");
                        return;
                    }
                    if (e.Request.Method == "POST") {
                        RespondToCatalog(env,e,()=>transcription.Start(job,e.Request.Content));
                        return;
                    }
                }
            }
            var catalogRequest = MusicCatalog.Resolve(uri);
            if (catalogRequest != null)
            {
                RespondToCatalog(env, e, catalogRequest);
                return;
            }
            string lyricsPath = LyricsCatalogPath(uri);
            if (lyricsPath != null)
            {
                RespondToLyrics(env, e, lyricsPath);
                return;
            }
            var data=resource==null ? null : Assembly.GetExecutingAssembly().GetManifestResourceStream(resource);
            e.Response=env.CreateWebResourceResponse(data,data==null?404:200,data==null?"Not found":"OK",
                "Content-Type: "+type+"\r\nCache-Control: no-store\r\nReferrer-Policy: strict-origin-when-cross-origin");
        }

        private async void RespondToAlignmentAudio(CoreWebView2Environment env, CoreWebView2WebResourceRequestedEventArgs request, string id)
        {
            using (var deferral = request.GetDeferral())
            {
                var bytes = await AlignmentAudio.Fetch(id);
                if (closed) return;
                request.Response = env.CreateWebResourceResponse(bytes == null ? null : new MemoryStream(bytes),
                    bytes == null ? 404 : 200, bytes == null ? "Unavailable" : "OK",
                    "Content-Type: application/octet-stream\r\nCache-Control: no-store");
            }
        }

        private void OpenSceneDisplay()
        {
            if (sceneDisplay != null) return;
            var mainMonitor = Forms.Screen.FromHandle(handle);
            var second = Array.Find(Forms.Screen.AllScreens, screen => screen.DeviceName != mainMonitor.DeviceName);
            var display = new SceneDisplay(second != null, webEnvironment, ServeUiResource) { Owner=this };
            sceneDisplay = display;
            display.Closed += delegate {
                if (Down(27)) previousKeys |= 1;
                sceneDisplay = null;
                if (!closed && Web.CoreWebView2 != null) Web.CoreWebView2.PostWebMessageAsString("sceneDisplayClosed");
            };
            display.Show();
            display.EnterFullscreen(second ?? mainMonitor);
            if (second == null) display.Activate();
            Web.CoreWebView2.PostWebMessageAsString("sceneDisplayOpen");
        }

        private void ApplyBounds(Rect bounds)
        {
            Left=bounds.Left; Top=bounds.Top; Width=bounds.Width; Height=bounds.Height;
        }
        private void SetPlaybackView(bool value)
        {
            if (!playing) {
                if (studio) {
                    DesktopLight.StudioActive=false;
                    audio.CaptureWaveform=true;
                }
                playing=true; previousKeys=0;
                audio.TargetProcess=(int)Web.CoreWebView2.BrowserProcessId;
                timer.Interval=PlaybackInterval;
                timer.Start();
            }
            SetFull(value);
        }
        private void SetStudio(bool enabled)
        {
            if (studio==enabled) return;
            studio=enabled;
            audio.CaptureWaveform=enabled;
            if (playing) return;
            DesktopLight.StudioActive=enabled;
            audio.TargetProcess=enabled ? Process.GetCurrentProcess().Id : 0;
        }
        private void SetFull(bool value)
        {
            if (Full==value) return;
            if (value) RememberWindow();
            Full=value;
            if (value) {
                var bounds=Forms.Screen.FromHandle(handle).Bounds;
                WindowState=WindowState.Normal;
                WindowStyle=WindowStyle.None;
                ResizeMode=ResizeMode.NoResize;
                SetWindowPos(handle,IntPtr.Zero,bounds.Left,bounds.Top,bounds.Width,bounds.Height,0x0040);
            } else {
                WindowStyle=WindowStyle.SingleBorderWindow;
                ResizeMode=ResizeMode.CanResize;
                ApplyBounds(videoBounds);
                if(maximized) WindowState=WindowState.Maximized;
            }
        }
        private void RememberWindow() {
            maximized=WindowState==WindowState.Maximized;
            videoBounds=WindowState==WindowState.Normal?new Rect(Left,Top,Width,Height):RestoreBounds;
        }
        private void EndPlayback() {
            if (!playing) return;
            if (sceneDisplay != null) sceneDisplay.Close();
            DesktopLight.PlayerOwns=false;
            playing=false;
            DesktopLight.StudioActive=studio;
            using (var process=Process.GetCurrentProcess())
                audio.TargetProcess=studio ? process.Id : 0;
            Level=0;
            lastPlayerAudio=0;
            UpdateHeartbeat(Stopwatch.GetTimestamp(), true);
        }
        private void MarkPlayerAudio(long now)
        {
            lastPlayerAudio = now;
            heartbeat.SetPlaying(false);
            SyncHeartbeatLight(now);
        }
        private void UpdateHeartbeat(long now, bool forceLightSync = false)
        {
            // Leave a little space after the last audible packet so rests and
            // brief buffering gaps do not restart the heartbeat mid-song.
            bool quiet = !playing || (now-lastPlayerAudio)/(double)Stopwatch.Frequency >= 1.2;
            heartbeat.SetPlaying(heartbeatEnabled && quiet);
            if (!playing)
            {
                if (studio || heartbeat.IsPlaying)
                {
                    var interval = studio ? TimeSpan.FromMilliseconds(25) : IdleLightInterval;
                    if (timer.Interval != interval) timer.Interval = interval;
                    if (!timer.IsEnabled) timer.Start();
                }
                else timer.Stop();
            }
            SyncHeartbeatLight(now, forceLightSync);
        }
        private void SyncHeartbeatLight(long now, bool force = false)
        {
            var browser = Web.CoreWebView2;
            if (browser == null || closed) return;
            bool running = heartbeat.IsPlaying;
            if (!force && heartbeatLightActive == running &&
                (!running || now - lastHeartbeatLightSync < Stopwatch.Frequency * .15)) return;
            heartbeatLightActive = running;
            lastHeartbeatLightSync = now;
            string phase = running ? heartbeat.PhaseSeconds.ToString("0.0000", CultureInfo.InvariantCulture) : "null";
            string period = heartbeat.PeriodSeconds.ToString("0.0000", CultureInfo.InvariantCulture);
            browser.PostWebMessageAsJson("{\"idleHeartbeatPhase\":" + phase + ",\"period\":" + period +
                ",\"hits\":" + heartbeat.LightHits + "}");
        }
        private static bool Down(int key){ return (GetAsyncKeyState(key)&0x8000)!=0; }
        private void ForwardMediaKey(object sender, System.Windows.Input.KeyEventArgs args)
        {
            if (!playing) return;
            string command;
            switch (args.Key)
            {
                case System.Windows.Input.Key.MediaPlayPause: command="mediaToggle"; break;
                case System.Windows.Input.Key.MediaNextTrack: command="mediaNext"; break;
                case System.Windows.Input.Key.MediaPreviousTrack: command="mediaPrevious"; break;
                case System.Windows.Input.Key.MediaStop: command="mediaStop"; break;
                default: return;
            }
            args.Handled=true;
            if (!args.IsRepeat) SendMediaCommand(command);
        }
        private IntPtr HandleAppCommand(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (message != 0x0319 || !playing) return IntPtr.Zero; // WM_APPCOMMAND
            string command;
            switch ((lParam.ToInt64() >> 16) & 0x0FFF)
            {
                case 11: command="mediaNext"; break;
                case 12: command="mediaPrevious"; break;
                case 13: command="mediaStop"; break;
                case 14: command="mediaToggle"; break;
                case 46: command="mediaPlay"; break;
                case 47: command="mediaPause"; break;
                default: return IntPtr.Zero;
            }
            handled=true;
            SendMediaCommand(command);
            return new IntPtr(1);
        }
        private void SendMediaCommand(string command)
        {
            long now = Stopwatch.GetTimestamp();
            if (lastMediaCommand == command && now-lastMediaKey < Stopwatch.Frequency*.09) return;
            lastMediaCommand = command;
            lastMediaKey = now;
            Web.CoreWebView2.PostWebMessageAsString(command);
        }
        private long lastStudioFrame;
        private void SendStudioAudio(CoreWebView2 browser, AudioActivity activity, bool connected, long now)
        {
            if (!IsVisible || WindowState==WindowState.Minimized || lastStudioFrame==activity.Time) return;
            if (now-lastStudioFrame<Stopwatch.Frequency/50) return;
            lastStudioFrame=activity.Time;
            bool valid=connected && now-activity.Time<Stopwatch.Frequency*.18;
            string waveform="";
            if (valid && activity.Waveform!=null && activity.Level>.0001) {
                var bytes=new byte[activity.Waveform.Length*2];
                Buffer.BlockCopy(activity.Waveform,0,bytes,0,bytes.Length);
                waveform=Convert.ToBase64String(bytes);
            }
            string json=String.Format(CultureInfo.InvariantCulture,
                "{{\"studioAudio\":[{0:0.0000},{1:0.0000},{2:0.0000},{3}],\"waveform\":\"{4}\"}}",
                valid?activity.Level:0,valid?activity.Bass:0,valid?activity.Beat:0,connected?1:0,waveform);
            browser.PostWebMessageAsJson(json);
            if (sceneDisplay!=null) sceneDisplay.SendAudio(json);
        }
        private void Tick()
        {
            var browser=Web.CoreWebView2;
            if (browser == null) return;
            long now = Stopwatch.GetTimestamp();
            if (studio && !playing) {
                var system = DesktopLight.SystemActivity;
                bool systemAudible = DesktopLight.SystemConnected &&
                    now-system.Time < Stopwatch.Frequency*.18 && system.Level >= .0015;
                // System capture excludes Aurora. Use Aurora's own idle beat when other apps are quiet.
                if (!systemAudible && heartbeat.IsPlaying && audio.Connected)
                    SendStudioAudio(browser,audio.Activity,true,now);
                else
                    SendStudioAudio(browser,system,DesktopLight.SystemConnected,now);
            }
            if (!playing) { SyncHeartbeatLight(now); return; }
            int keys=0;
            if (GetForegroundWindow()==handle) {
                if ((!studioPanel || sceneDisplay!=null) && Down(27)) keys|=1;
                if (!studioPanel && Down(113)) keys|=2;
                if (!studioPanel && Down(122)) keys|=4;
            }
            int pressed=keys & ~previousKeys;
            previousKeys=keys;
            if((pressed&1)!=0 && sceneDisplay!=null) sceneDisplay.Close();
            else if((pressed&1)!=0) browser.PostWebMessageAsString("exit");
            else if((pressed&2)!=0) browser.PostWebMessageAsString("lighting");
            else if((pressed&4)!=0) browser.PostWebMessageAsString("toggleView");
            var sample=audio.Activity;
            if (studio) SendStudioAudio(browser,sample,audio.Connected,now);
            double age=(now-sample.Time)/(double)Stopwatch.Frequency;
            bool fresh=audio.Connected && age<.13;
            bool audible = fresh ? sample.Level >= .0015 : browser.IsDocumentPlayingAudio;
            if (audible) MarkPlayerAudio(now);
            else UpdateHeartbeat(now);
            Level=fresh ? Math.Min(1, Math.Max(sample.Beat*Math.Exp(-age/.105),
                .55*Math.Sqrt(sample.Bass*2.4 + sample.Level*.8))) : 0;
            double bass = fresh ? Math.Min(1, Math.Sqrt(sample.Bass * 4)) : 0;
            browser.PostWebMessageAsJson(String.Format(CultureInfo.InvariantCulture,
                "{{\"audioLevel\":{0:0.0000},\"bass\":{1:0.0000}}}", Level, bass));
        }
        [DllImport("user32")] private static extern bool SetWindowPos(IntPtr handle, IntPtr z,int x,int y,int width,int height,uint flags);
        [DllImport("dwmapi")] private static extern int DwmSetWindowAttribute(IntPtr handle, uint attribute, ref int value, uint size);
        [DllImport("user32")] private static extern short GetAsyncKeyState(int key);
        [DllImport("user32")] private static extern IntPtr GetForegroundWindow();
    }
}
