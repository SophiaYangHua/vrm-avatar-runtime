using System.Collections.Generic;
using System.Drawing;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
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

    private const int ControlPort = 17890;
    private static readonly HttpClient Http = new();

    private readonly WebView2 webView = new();
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip trayMenu;
    private readonly Dictionary<string, TaskCompletionSource<string>> pendingCommands = new();
    private TcpListener controlListener;
    private string distRoot = string.Empty;
    private LlmOverride llmOverride;
    private bool llmOverrideLoaded;

    /// <summary>可选：publish\llm.json 里配置其它 OpenAI 兼容服务（不改代码即可换模型）。</summary>
    private sealed class LlmOverride
    {
        public string UpstreamBase { get; set; }
        public string ApiKey { get; set; }
        public string Model { get; set; }
    }

    private LlmOverride LoadLlmOverride()
    {
        if (llmOverrideLoaded) return llmOverride;
        llmOverrideLoaded = true;
        try
        {
            string file = Path.Combine(AppContext.BaseDirectory, "llm.json");
            if (File.Exists(file))
            {
                var options = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
                llmOverride = JsonSerializer.Deserialize<LlmOverride>(File.ReadAllText(file), options);
                LogControl($"llm.json loaded base={llmOverride?.UpstreamBase} model={llmOverride?.Model}");
            }
        }
        catch (Exception ex)
        {
            LogControl("llm.json ERR " + ex.Message);
        }
        return llmOverride;
    }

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
            distRoot = ResolveDistFolder();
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

            // 本地服务同时托管页面、/llm 转发与控制接口，页面直接走 http://127.0.0.1:17890
            StartControlServer();
            webView.CoreWebView2.Navigate($"http://127.0.0.1:{ControlPort}/index.html?pet=1");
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
                case "pet-result":
                    {
                        string id = root.GetProperty("id").GetString();
                        TaskCompletionSource<string> tcs;
                        lock (pendingCommands)
                        {
                            if (!pendingCommands.TryGetValue(id, out tcs)) break;
                            pendingCommands.Remove(id);
                        }
                        tcs.TrySetResult(e.WebMessageAsJson);
                        break;
                    }
            }
        }
        catch
        {
            // 忽略格式异常的宿主消息
        }
    }

    /// <summary>把页面里的 /llm/* 请求转发到 https://api.deepseek.com（等价于 vite 开发代理）。</summary>
    private async Task ProxyLlmAsync(NetworkStream stream, string method, string path, string authorization, string body)
    {
        try
        {
            var cfg = LoadLlmOverride();
            string upstream = "https://api.deepseek.com";
            string auth = authorization;
            string payloadBody = body;
            if (cfg != null)
            {
                if (!string.IsNullOrWhiteSpace(cfg.UpstreamBase)) upstream = cfg.UpstreamBase.TrimEnd('/');
                if (!string.IsNullOrWhiteSpace(cfg.ApiKey)) auth = "Bearer " + cfg.ApiKey.Trim();
                if (!string.IsNullOrWhiteSpace(cfg.Model) && !string.IsNullOrEmpty(payloadBody))
                {
                    payloadBody = Regex.Replace(
                        payloadBody,
                        "\"model\"\\s*:\\s*\"[^\"]*\"",
                        $"\"model\":\"{cfg.Model.Trim()}\"");
                }
            }

            string target = upstream + path.Substring("/llm".Length);
            LogControl($"llm {method} {path} -> {upstream}");
            using var request = new HttpRequestMessage(new HttpMethod(method), target);
            if (!string.IsNullOrEmpty(payloadBody))
            {
                request.Content = new StringContent(payloadBody, Encoding.UTF8, "application/json");
            }
            if (!string.IsNullOrEmpty(auth))
            {
                request.Headers.TryAddWithoutValidation("Authorization", auth);
            }
            using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
            byte[] payload = await response.Content.ReadAsByteArrayAsync();
            string contentType = response.Content.Headers.ContentType?.ToString() ?? "application/json";
            LogControl($"llm response {(int)response.StatusCode} bytes={payload.Length}");
            await WriteResponseAsync(stream, (int)response.StatusCode, response.ReasonPhrase ?? "OK", contentType, payload, false);
        }
        catch (Exception ex)
        {
            LogControl("llm ERR " + ex.Message);
            byte[] payload = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { error = new { message = ex.Message } }));
            await WriteResponseAsync(stream, 502, "Bad Gateway", "application/json; charset=utf-8", payload, false);
        }
    }

    /// <summary>托管 dist 里的静态文件，让桌宠页面可以像网页一样从本地回环地址访问。</summary>
    private async Task ServeStaticAsync(NetworkStream stream, string method, string rawPath)
    {
        string pathOnly = rawPath.Split('?')[0];
        if (string.Equals(pathOnly, "/favicon.ico", StringComparison.OrdinalIgnoreCase))
        {
            await WriteResponseAsync(stream, 204, "No Content", "text/plain", Array.Empty<byte>(), true);
            return;
        }

        string decoded;
        try { decoded = Uri.UnescapeDataString(pathOnly); }
        catch { decoded = pathOnly; }
        if (string.IsNullOrEmpty(decoded) || decoded == "/") decoded = "/index.html";

        string root = Path.GetFullPath(distRoot);
        string full = Path.GetFullPath(Path.Combine(root, decoded.TrimStart('/').Replace('/', Path.DirectorySeparatorChar)));
        if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            byte[] notFound = Encoding.UTF8.GetBytes("not found");
            await WriteResponseAsync(stream, 404, "Not Found", "text/plain; charset=utf-8", notFound, method == "HEAD");
            return;
        }

        byte[] bytes = await File.ReadAllBytesAsync(full);
        await WriteResponseAsync(stream, 200, "OK", GetMime(full), bytes, method == "HEAD");
    }

    private static string GetMime(string file)
    {
        switch (Path.GetExtension(file).ToLowerInvariant())
        {
            case ".html": return "text/html; charset=utf-8";
            case ".js":
            case ".mjs": return "text/javascript; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".json": return "application/json; charset=utf-8";
            case ".wasm": return "application/wasm";
            case ".png": return "image/png";
            case ".jpg":
            case ".jpeg": return "image/jpeg";
            case ".svg": return "image/svg+xml";
            case ".webp": return "image/webp";
            case ".mp3": return "audio/mpeg";
            default: return "application/octet-stream";
        }
    }

    private static async Task WriteResponseAsync(NetworkStream stream, int status, string reason, string contentType, byte[] payload, bool headOnly)
    {
        string head =
            $"HTTP/1.1 {status} {reason}\r\n" +
            $"Content-Type: {contentType}\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n" +
            $"Content-Length: {payload.Length}\r\n\r\n";
        byte[] headBytes = Encoding.ASCII.GetBytes(head);
        await stream.WriteAsync(headBytes, 0, headBytes.Length);
        if (!headOnly && payload.Length > 0)
        {
            await stream.WriteAsync(payload, 0, payload.Length);
        }
        await stream.FlushAsync();
    }

    /// <summary>启动本地控制接口：127.0.0.1:17890，供外部（如 TRAE）指挥桌宠说话/动作。</summary>
    private void StartControlServer()
    {
        if (controlListener != null) return;
        try
        {
            controlListener = new TcpListener(IPAddress.Loopback, ControlPort);
            controlListener.Start();
            _ = Task.Run(async () =>
            {
                while (true)
                {
                    try
                    {
                        TcpClient client = await controlListener.AcceptTcpClientAsync();
                        _ = Task.Run(() => HandleControlClientAsync(client));
                    }
                    catch
                    {
                        break;
                    }
                }
            });
        }
        catch
        {
            // 端口被占用或无法监听时忽略，不影响桌宠主体功能
        }
    }

    private static void LogControl(string message)
    {
        try
        {
            File.AppendAllText(
                Path.Combine(AppContext.BaseDirectory, "control.log"),
                $"{DateTime.Now:HH:mm:ss} {message}{Environment.NewLine}");
        }
        catch
        {
            // 日志失败不影响主流程
        }
    }

    private async Task HandleControlClientAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                using NetworkStream stream = client.GetStream();
                var buffer = new List<byte>();
                byte[] chunk = new byte[4096];
                int headerEnd = -1;

                while (headerEnd < 0)
                {
                    int n = await stream.ReadAsync(chunk, 0, chunk.Length);
                    if (n <= 0) return;
                    for (int i = 0; i < n; i++) buffer.Add(chunk[i]);
                    headerEnd = FindHeaderEnd(buffer);
                    if (buffer.Count > 1024 * 1024) return;
                }

                byte[] raw = buffer.ToArray();
                string headerText = Encoding.ASCII.GetString(raw, 0, headerEnd);
                string[] lines = headerText.Split("\r\n");
                string[] firstLine = lines[0].Split(' ');
                if (firstLine.Length < 2) return;
                string method = firstLine[0].ToUpperInvariant();
                string path = firstLine[1];

                int contentLength = 0;
                string authorization = string.Empty;
                foreach (string line in lines)
                {
                    if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    {
                        int.TryParse(line.Substring("Content-Length:".Length).Trim(), out contentLength);
                    }
                    else if (line.StartsWith("Authorization:", StringComparison.OrdinalIgnoreCase))
                    {
                        authorization = line.Substring("Authorization:".Length).Trim();
                    }
                }

                int bodyStart = headerEnd + 4;
                while (raw.Length - bodyStart < contentLength)
                {
                    int n = await stream.ReadAsync(chunk, 0, chunk.Length);
                    if (n <= 0) break;
                    var merged = new List<byte>(raw);
                    for (int i = 0; i < n; i++) merged.Add(chunk[i]);
                    raw = merged.ToArray();
                }

                string body = contentLength > 0
                    ? Encoding.UTF8.GetString(raw, bodyStart, Math.Min(contentLength, raw.Length - bodyStart))
                    : string.Empty;

                if (path.StartsWith("/llm", StringComparison.OrdinalIgnoreCase)
                    && (path.Length == 4 || path[4] == '/' || path[4] == '?'))
                {
                    await ProxyLlmAsync(stream, method, path, authorization, body);
                    return;
                }

                if (path.StartsWith("/status", StringComparison.OrdinalIgnoreCase))
                {
                    await WriteHttpAsync(stream, 200, "OK",
                        "{\"ok\":true,\"app\":\"TraePet\",\"port\":17890}");
                    return;
                }

                if (path.StartsWith("/control", StringComparison.OrdinalIgnoreCase))
                {
                    string action = string.Empty;
                    string text = string.Empty;
                    if (!string.IsNullOrWhiteSpace(body))
                    {
                        using var doc = JsonDocument.Parse(body);
                        var root = doc.RootElement;
                        if (root.TryGetProperty("action", out var a)) action = a.GetString() ?? string.Empty;
                        if (root.TryGetProperty("text", out var t)) text = t.GetString() ?? string.Empty;
                        if (string.IsNullOrEmpty(action) && root.TryGetProperty("say", out var say))
                        {
                            action = "say";
                            text = say.GetString() ?? string.Empty;
                        }
                        else if (string.IsNullOrEmpty(action) && root.TryGetProperty("chat", out var chat))
                        {
                            action = "chat";
                            text = chat.GetString() ?? string.Empty;
                        }
                    }
                    if (string.IsNullOrEmpty(action))
                    {
                        await WriteHttpAsync(stream, 400, "Bad Request",
                            "{\"ok\":false,\"error\":\"缺少 action 参数\"}");
                        return;
                    }
                    LogControl($"command {action} text={text}");
                    string result = await SendCommandAsync(action, text);
                    LogControl($"result {result}");
                    await WriteHttpAsync(stream, 200, "OK", result);
                    return;
                }

                if (method == "GET" || method == "HEAD")
                {
                    await ServeStaticAsync(stream, method, path);
                    return;
                }

                await WriteHttpAsync(stream, 404, "Not Found", "{\"ok\":false,\"error\":\"not found\"}");
            }
            catch (Exception ex)
            {
                LogControl("ERR " + ex);
                try
                {
                    await WriteHttpAsync(client.GetStream(), 500, "Internal Server Error",
                        JsonSerializer.Serialize(new { ok = false, error = ex.Message }));
                }
                catch
                {
                    // 连接已断开
                }
            }
        }
    }

    private static int FindHeaderEnd(List<byte> buffer)
    {
        for (int i = 0; i <= buffer.Count - 4; i++)
        {
            if (buffer[i] == 13 && buffer[i + 1] == 10 && buffer[i + 2] == 13 && buffer[i + 3] == 10)
            {
                return i;
            }
        }
        return -1;
    }

    private static async Task WriteHttpAsync(NetworkStream stream, int status, string reason, string json)
    {
        byte[] payload = Encoding.UTF8.GetBytes(json);
        await WriteResponseAsync(stream, status, reason, "application/json; charset=utf-8", payload, false);
    }

    private async Task<string> SendCommandAsync(string action, string text)
    {
        string id = Guid.NewGuid().ToString("N");
        var tcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (pendingCommands) pendingCommands[id] = tcs;

        string payload = JsonSerializer.Serialize(new
        {
            type = "pet-command",
            id,
            action,
            text = text ?? string.Empty,
        });

        // WebView2 只能在 UI 线程访问，控制服务跑在后台线程，必须切回 UI 线程发送
        void Post()
        {
            try
            {
                var core = webView.CoreWebView2;
                if (core == null)
                {
                    tcs.TrySetException(new InvalidOperationException("WebView 尚未就绪"));
                    return;
                }
                core.PostWebMessageAsJson(payload);
            }
            catch (Exception ex)
            {
                tcs.TrySetException(ex);
            }
        }

        try
        {
            webView.BeginInvoke(new Action(Post));
        }
        catch (Exception ex)
        {
            tcs.TrySetException(ex);
        }

        Task finished = await Task.WhenAny(tcs.Task, Task.Delay(90000));
        lock (pendingCommands) pendingCommands.Remove(id);
        if (finished != tcs.Task) throw new TimeoutException("桌宠响应超时");
        return await tcs.Task;
    }

    private void Quit()
    {
        tray.Visible = false;
        Close();
        Application.Exit();
    }
}
