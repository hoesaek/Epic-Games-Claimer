// Notification area icon for Epic Games Claimer. C# 5, built with the csc.exe that ships with Windows.
// It holds no logic: every 2 s it tells the app how long the user has been idle and shows what
// the app answers (status, menu, notifications). It closes itself when the app exits.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Windows shows the title as the sender of the notifications.
[assembly: AssemblyTitle("Epic Games Claimer")]
[assembly: AssemblyProduct("Epic Games Claimer")]
[assembly: AssemblyVersion("2.0.0.0")]

static class Program {
    [STAThread]
    static void Main(string[] args) {
        if (args.Length < 2) return;
        try { SetProcessDPIAware(); } catch (Exception) { }
        Application.EnableVisualStyles();
        Application.Run(new Tray(args[0].TrimEnd('/'), int.Parse(args[1])));
    }

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
}

class Tray : ApplicationContext {
    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public uint Size; public uint Time; }

    [DllImport("user32.dll")]
    static extern bool GetLastInputInfo(ref LastInput info);

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    readonly string baseUrl;
    readonly Process app;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly Timer timer = new Timer();
    readonly ToolStripMenuItem status = new ToolStripMenuItem();
    readonly ToolStripMenuItem resolve = new ToolStripMenuItem();
    readonly ToolStripMenuItem claim = new ToolStripMenuItem("Récupérer maintenant");
    readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    string state = "";
    string noteUrl;
    string noteAction;
    bool polling;
    int failures;

    public Tray(string baseUrl, int appPid) {
        this.baseUrl = baseUrl;
        try { app = Process.GetProcessById(appPid); } catch (ArgumentException) { Environment.Exit(0); }

        var menu = new ContextMenuStrip();
        status.Enabled = false;
        resolve.Visible = false;
        resolve.Font = new Font(resolve.Font, FontStyle.Bold);
        resolve.Click += delegate { Post("/api/resolve"); };
        claim.Click += delegate { Post("/api/claim"); };
        menu.Items.Add(status);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(resolve);
        menu.Items.Add(claim);
        menu.Items.Add("Ouvrir le tableau de bord", null, delegate { Open(baseUrl + "/"); });
        menu.Items.Add("Paramètres", null, delegate { Open(baseUrl + "/#parametres"); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quitter", null, delegate { Post("/api/quit"); });

        icon.ContextMenuStrip = menu;
        icon.Text = "Epic Games Claimer";
        icon.Icon = IconFor("idle");
        icon.MouseClick += delegate (object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) Open(baseUrl + "/"); };
        icon.BalloonTipClicked += delegate {
            if (noteAction != null) Post(noteAction);
            else if (noteUrl != null) Open(noteUrl);
        };
        icon.Visible = true;

        timer.Interval = 2000;
        timer.Tick += delegate { Poll(); };
        timer.Start();
        Poll();
    }

    static uint IdleSeconds() {
        var info = new LastInput();
        info.Size = (uint)Marshal.SizeOf(info);
        if (!GetLastInputInfo(ref info)) return 0;
        return unchecked((uint)Environment.TickCount - info.Time) / 1000;
    }

    WebClient Client() {
        var client = new WebClient();
        client.Encoding = Encoding.UTF8;
        client.Headers["X-Requested-With"] = "dashboard";
        return client;
    }

    void Poll() {
        if (app.HasExited) { Quit(); return; }
        if (polling) return;
        polling = true;
        var client = Client();
        client.UploadStringCompleted += delegate (object s, UploadStringCompletedEventArgs e) {
            polling = false;
            client.Dispose();
            if (e.Error != null) {
                if (++failures >= 15) Quit();
                return;
            }
            failures = 0;
            try { Show(json.Deserialize<Dictionary<string, object>>(e.Result)); } catch (Exception) { }
        };
        client.UploadStringAsync(new Uri(baseUrl + "/api/tray?idle=" + IdleSeconds()), "");
    }

    static string Text(Dictionary<string, object> data, string key) {
        object value;
        return data.TryGetValue(key, out value) && value != null ? value.ToString() : null;
    }

    void Show(Dictionary<string, object> data) {
        string tooltip = Text(data, "tooltip") ?? "Epic Games Claimer";
        icon.Text = tooltip.Length > 63 ? tooltip.Substring(0, 62) + "…" : tooltip;
        status.Text = Text(data, "status") ?? "";
        string label = Text(data, "resolve");
        resolve.Visible = label != null;
        resolve.Text = label ?? "";
        claim.Enabled = Text(data, "busy") != "True";

        string next = Text(data, "state") ?? "idle";
        if (next != state) { state = next; icon.Icon = IconFor(state); }

        object raw;
        var note = data.TryGetValue("note", out raw) ? raw as Dictionary<string, object> : null;
        if (note != null) {
            noteUrl = Text(note, "url");
            noteAction = Text(note, "action");
            icon.ShowBalloonTip(15000, Text(note, "title") ?? "Epic Games Claimer", Text(note, "text") ?? "", ToolTipIcon.None);
        }
    }

    void Post(string path) {
        var client = Client();
        client.UploadStringCompleted += delegate { client.Dispose(); Poll(); };
        client.UploadStringAsync(new Uri(baseUrl + path), "");
    }

    static void Open(string url) {
        try { Process.Start(url); } catch (Exception) { }
    }

    Icon IconFor(string name) {
        Icon cached;
        if (icons.TryGetValue(name, out cached)) return cached;
        int size = Math.Max(16, SystemInformation.SmallIconSize.Width);
        using (var bitmap = new Bitmap(size, size)) {
            using (var g = Graphics.FromImage(bitmap)) {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                float s = size / 32f;
                var box = new RectangleF(1 * s, 1 * s, 30 * s, 30 * s);
                using (var path = Rounded(box, 7 * s))
                using (var fill = new LinearGradientBrush(box, Color.FromArgb(255, 255, 122, 24), Color.FromArgb(255, 229, 57, 53), 45f)) {
                    g.FillPath(fill, path);
                }
                // A gift box: lid, body and ribbon.
                using (var white = new SolidBrush(Color.White)) {
                    g.FillRectangle(white, 7 * s, 11 * s, 18 * s, 5 * s);
                    g.FillRectangle(white, 9 * s, 17 * s, 14 * s, 9 * s);
                    using (var ribbon = new SolidBrush(Color.FromArgb(255, 240, 90, 40))) g.FillRectangle(ribbon, 14.5f * s, 11 * s, 3 * s, 15 * s);
                    using (var pen = new Pen(Color.White, 2.2f * s)) {
                        g.DrawEllipse(pen, 10 * s, 5.5f * s, 6 * s, 5 * s);
                        g.DrawEllipse(pen, 16 * s, 5.5f * s, 6 * s, 5 * s);
                    }
                }
                Color? dot = null;
                if (name == "attention") dot = Color.FromArgb(255, 255, 214, 0);
                else if (name == "working") dot = Color.FromArgb(255, 41, 182, 246);
                else if (name == "error") dot = Color.FromArgb(255, 120, 120, 120);
                if (dot.HasValue) {
                    using (var ring = new SolidBrush(Color.FromArgb(255, 20, 20, 20))) g.FillEllipse(ring, 18 * s, 18 * s, 14 * s, 14 * s);
                    using (var brush = new SolidBrush(dot.Value)) g.FillEllipse(brush, 20 * s, 20 * s, 10 * s, 10 * s);
                }
            }
            IntPtr handle = bitmap.GetHicon();
            var result = (Icon)Icon.FromHandle(handle).Clone();
            DestroyIcon(handle);
            icons[name] = result;
            return result;
        }
    }

    static GraphicsPath Rounded(RectangleF r, float radius) {
        var path = new GraphicsPath();
        float d = radius * 2;
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    void Quit() {
        timer.Stop();
        icon.Visible = false;
        icon.Dispose();
        ExitThread();
    }
}
