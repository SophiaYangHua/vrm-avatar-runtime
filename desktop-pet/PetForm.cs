using System.Drawing;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TraePet;

/// <summary>
/// 桌面宠物窗口：无边框、透明背景、始终置顶，内部用 WebView2 加载项目的桌宠模式页面。
/// </summary>
public sealed class PetForm : Form
{
    private const int PetWidth = 400;
    private const int PetHeight = 560;

    private readonly WebView2 webView = new();
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip trayMenu;

    [DllImport("user32.dll")]
    private static extern int GetDpiForWindow(IntPtr hwnd);

    public PetForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        Text = "TRAE 桌宠";
        ClientSize = new Size(PetWidth, PetHeight);
        // 用颜色键把窗口挖空，配合 WebView2 透明背景实现透明桌面宠物
        BackColor = Color.Fuchsia;
        TransparencyKey = Color.Fuchsia;
        DoubleBuffered = true;

        webView.Dock = DockStyle.Fill;
        webView.DefaultBackgroundColor = Color.Transparent;
        Controls.Add(webView);

        trayMenu = new ContextMenuStrip();
        trayMenu.Items.Add("回到右下角", null, (_, _) => MoveToCorner());
        trayMenu.Items.Add("退出桌宠", null, (_, _) => Quit());
        tray = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "TRAE 桌宠",
            Visible = true,
            ContextMenuStrip = trayMenu,
        };
        tray.DoubleClick += (_, _) => MoveToCorner();

        MoveToCorner();
        Shown += async (_, _) => await InitWebViewAsync();
        FormClosed += (_, _) =>
        {
            tray.Visible = false;
            tray.Dispose();
        };
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW：不出现在 Alt+Tab 与任务栏
            return cp;
        }
    }

    private void MoveToCorner()
    {
        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
        Location = new Point(area.Right - Width - 24, area.Bottom - Height - 8);
    }

    private async Task InitWebViewAsync()
    {
        try
        {
            string dist = ResolveDistFolder();
            string userData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "TraePet", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, userData);
            await webView.EnsureCoreWebView2Async(env);

            webView.DefaultBackgroundColor = Color.Transparent;
            var settings = webView.CoreWebView2.Settings;
            settings.AreDefaultContextMenusEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsZoomControlEnabled = false;
            settings.IsSwipeNavigationEnabled = false;

            webView.CoreWebView2.WebMessageReceived += OnWebMessage;
            webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                "pet.local", dist, CoreWebView2HostResourceAccessKind.Allow);
            webView.CoreWebView2.Navigate("https://pet.local/index.html?pet=1");
        }
        catch (Exception ex)
        {
            MessageBox.Show($"桌宠启动失败：{ex.Message}", "TRAE 桌宠", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Quit();
        }
    }

    /// <summary>优先用程序自带的 dist，找不到再从上级目录找，最后提示构建。</summary>
    private static string ResolveDistFolder()
    {
        string local = Path.Combine(AppContext.BaseDirectory, "dist");
        if (File.Exists(Path.Combine(local, "index.html"))) return local;

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (int i = 0; i < 8 && dir != null; i++, dir = dir.Parent)
        {
            string candidate = Path.Combine(dir.FullName, "dist");
            if (File.Exists(Path.Combine(candidate, "index.html"))) return candidate;
        }
        throw new DirectoryNotFoundException("找不到 dist 目录，请先在项目目录执行 npm run build");
    }

    private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeEl)) return;
            switch (typeEl.GetString())
            {
                case "pet-drag":
                    {
                        double scale = GetDpiForWindow(Handle) / 96.0;
                        double dx = root.GetProperty("dx").GetDouble();
                        double dy = root.GetProperty("dy").GetDouble();
                        Left += (int)Math.Round(dx * scale);
                        Top += (int)Math.Round(dy * scale);
                        break;
                    }
                case "pet-reset":
                    MoveToCorner();
                    break;
                case "pet-quit":
                    Quit();
                    break;
            }
        }
        catch
        {
            // 忽略格式异常的宿主消息
        }
    }

    private void Quit()
    {
        tray.Visible = false;
        Close();
        Application.Exit();
    }
}
