using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Axe.Windows.Automation;
using Axe.Windows.Automation.Data;
using FlaUI.Core;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using FlaUI.Core.WindowsAPI;
using FlaUI.UIA3;

namespace A11yFixup.Win;

/// <summary>One UI Automation session shared by all requests from one MCP server.</summary>
internal sealed class Session : IDisposable
{
    private readonly UIA3Automation _automation = new();
    private readonly Dictionary<int, Application> _launched = new();

    public JsonNode Launch(LaunchParams p)
    {
        Application app;
        if (!string.IsNullOrEmpty(p.Aumid))
        {
            app = Application.LaunchStoreApp(p.Aumid);
        }
        else if (!string.IsNullOrEmpty(p.Exe))
        {
            if (!File.Exists(p.Exe)) throw new RpcException(-32602, $"{p.Exe} does not exist");
            var psi = new ProcessStartInfo(p.Exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(p.Exe)! };
            foreach (var a in p.Args ?? []) psi.ArgumentList.Add(a);
            app = Application.Launch(psi);
        }
        else throw new RpcException(-32602, "launch needs exe or aumid");

        var window = app.GetMainWindow(_automation, TimeSpan.FromMilliseconds(p.WaitMs ?? 30_000))
            ?? throw new RpcException(-32002, "The app started but no main window appeared.");
        _launched[app.ProcessId] = app;
        return JsonSerializer.SerializeToNode(new { processId = app.ProcessId, window = new WindowInfo(window.Title, window.Properties.NativeWindowHandle.ValueOrDefault.ToInt64(), app.ProcessId) }, Json.Options)!;
    }

    public JsonNode Kill(KillParams p)
    {
        if (_launched.Remove(p.ProcessId, out var app))
        {
            try { app.Close(); if (!app.HasExited) app.Kill(); } catch { /* already gone */ }
            app.Dispose();
        }
        else
        {
            try { Process.GetProcessById(p.ProcessId).Kill(entireProcessTree: true); } catch { /* already gone */ }
        }
        return JsonValue.Create(true)!;
    }

    private IEnumerable<Window> TopLevelWindows(int processId)
    {
        var desktop = _automation.GetDesktop();
        return desktop.FindAllChildren(cf => cf.ByProcessId(processId).And(cf.ByControlType(ControlType.Window)))
            .Select(e => e.AsWindow());
    }

    public JsonNode ListWindows(KillParams p) =>
        JsonSerializer.SerializeToNode(TopLevelWindows(p.ProcessId).Select(w => new WindowInfo(w.Title, w.Properties.NativeWindowHandle.ValueOrDefault.ToInt64(), p.ProcessId)).ToList(), Json.Options)!;

    private Window FindWindow(int processId, string? title, int timeoutMs = 10_000)
    {
        var sw = Stopwatch.StartNew();
        while (true)
        {
            var windows = TopLevelWindows(processId).ToList();
            // Modal dialogs are often children of the main window rather than top level.
            var all = windows.Concat(windows.SelectMany(w => w.FindAllChildren(cf => cf.ByControlType(ControlType.Window)).Select(c => c.AsWindow()))).ToList();
            var match = string.IsNullOrEmpty(title)
                ? all.FirstOrDefault()
                : all.FirstOrDefault(w => string.Equals(w.Title, title, StringComparison.OrdinalIgnoreCase))
                  ?? all.FirstOrDefault(w => w.Title?.Contains(title, StringComparison.OrdinalIgnoreCase) == true);
            if (match is not null) return match;
            if (sw.ElapsedMilliseconds > timeoutMs)
                throw new RpcException(-32003, $"No window{(title is null ? "" : $" titled \"{title}\"")} found for process {processId}. Windows: {string.Join(", ", windows.Select(w => $"\"{w.Title}\""))}");
            Thread.Sleep(250);
        }
    }

    public JsonNode Scan(ScanParams p)
    {
        if (p.Steps is { Length: > 0 })
        {
            var root = FindWindow(p.ProcessId, null);
            foreach (var step in p.Steps) Steps.Run(_automation, root, step, title => FindWindow(p.ProcessId, title));
            Thread.Sleep(400); // let the UI settle (animations, focus changes)
        }
        var window = FindWindow(p.ProcessId, p.WindowTitle);
        var hwnd = window.Properties.NativeWindowHandle.ValueOrDefault;
        var info = new WindowInfo(window.Title ?? "", hwnd.ToInt64(), p.ProcessId);

        var builder = Config.Builder.ForProcessId(p.ProcessId);
        if (!string.IsNullOrEmpty(p.OutputDir))
        {
            Directory.CreateDirectory(p.OutputDir);
            builder = builder.WithOutputDirectory(p.OutputDir).WithOutputFileFormat(OutputFileFormat.A11yTest);
        }
        else builder = builder.WithOutputFileFormat(OutputFileFormat.None);

        var scanner = ScannerFactory.CreateScanner(builder.Build());
        var output = scanner.Scan(new ScanOptions(p.ScanId ?? $"scan-{DateTime.UtcNow:yyyyMMddHHmmss}", hwnd));
        var windowOutput = output.WindowScanOutputs.FirstOrDefault();
        var errors = new List<WinScanError>();
        var ruleFilter = p.Rules is { Length: > 0 } ? new HashSet<string>(p.Rules, StringComparer.OrdinalIgnoreCase) : null;
        foreach (var e in windowOutput?.Errors ?? [])
        {
            var ruleId = e.Rule.ID.ToString();
            if (ruleFilter is not null && !ruleFilter.Contains(ruleId)) continue;
            errors.Add(new WinScanError(
                ruleId,
                e.Rule.Description,
                e.Rule.HowToFix,
                e.Rule.Standard.ToString(),
                e.Rule.PropertyID,
                Elements.Describe(e.Element)));
        }
        var a11ytest = windowOutput?.OutputFile.A11yTest;
        return JsonSerializer.SerializeToNode(new WinScanResult(Versions.AxeWindowsEngine, info, p.State, a11ytest, errors, null), Json.Options)!;
    }

    public void Dispose()
    {
        foreach (var app in _launched.Values)
        {
            try { app.Close(); if (!app.HasExited) app.Kill(); } catch { /* ignore */ }
            app.Dispose();
        }
        _launched.Clear();
        _automation.Dispose();
    }
}

internal static class Elements
{
    private static string? Prop(ElementInfo e, string key) =>
        e.Properties is not null && e.Properties.TryGetValue(key, out var v) && !string.IsNullOrEmpty(v) ? v : null;

    /// <summary>"Button(50000)" → "Button"; Axe.Windows reports control types with their ids.</summary>
    private static string? ControlTypeName(string? raw) =>
        raw is null ? null : raw.Split('(')[0].Trim();

    private static string Segment(ElementInfo e)
    {
        var type = ControlTypeName(Prop(e, "ControlType")) ?? "Element";
        var id = Prop(e, "AutomationId") ?? Prop(e, "Name");
        return id is null ? type : $"{type}[{id}]";
    }

    public static WinElement Describe(ElementInfo e)
    {
        var chain = new List<string>();
        for (var cur = e; cur is not null && chain.Count < 30; cur = cur.Parent) chain.Add(Segment(cur));
        chain.Reverse();
        return new WinElement(
            Prop(e, "Name"),
            Prop(e, "AutomationId"),
            ControlTypeName(Prop(e, "ControlType")),
            Prop(e, "LocalizedControlType"),
            Prop(e, "ClassName"),
            Prop(e, "FrameworkId"),
            Prop(e, "BoundingRectangle"),
            string.Join("/", chain),
            Prop(e, "HelpText"));
    }
}

internal static class Versions
{
    public static readonly string Sidecar = typeof(Versions).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";
    public static readonly EngineInfo AxeWindowsEngine = new("axe-windows", typeof(ScannerFactory).Assembly.GetName().Version?.ToString(3) ?? "unknown");
    public static object Describe() => new
    {
        sidecar = Sidecar,
        axeWindows = AxeWindowsEngine.Version,
        flaUI = typeof(UIA3Automation).Assembly.GetName().Version?.ToString(3),
        runtime = Environment.Version.ToString(),
        arch = System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString(),
    };
}
