using System.Diagnostics;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using FlaUI.Core.WindowsAPI;
using FlaUI.UIA3;

namespace A11yFixup.Win;

/// <summary>Declarative steps that bring an app into a UI state (open a dialog, show an error).</summary>
internal static class Steps
{
    public static void Run(UIA3Automation automation, Window root, Step step, Func<string?, Window> findWindow)
    {
        var timeout = step.Ms ?? 5_000;
        switch (step.Action)
        {
            case "wait":
                Thread.Sleep(step.Ms ?? 500);
                return;
            case "key":
                Keyboard.Type(ParseKey(step.Key ?? "Enter"));
                return;
            case "closeWindow":
                findWindow(step.Name).Close();
                return;
        }

        var element = Find(root, step, timeout, findWindow);
        switch (step.Action)
        {
            case "waitFor":
                return;
            case "invoke":
                if (element.Patterns.Invoke.IsSupported) element.Patterns.Invoke.Pattern.Invoke();
                else element.Click();
                return;
            case "click":
                element.Click();
                return;
            case "focus":
                element.Focus();
                return;
            case "type":
            {
                var text = step.TextFromEnv is not null
                    ? Environment.GetEnvironmentVariable(step.TextFromEnv) ?? throw new RpcException(-32602, $"Environment variable {step.TextFromEnv} is not set")
                    : step.Text ?? "";
                element.Focus();
                if (element.Patterns.Value.IsSupported && !element.Patterns.Value.Pattern.IsReadOnly) element.Patterns.Value.Pattern.SetValue(text);
                else Keyboard.Type(text);
                return;
            }
            case "expand":
                element.Patterns.ExpandCollapse.Pattern.Expand();
                return;
            case "collapse":
                element.Patterns.ExpandCollapse.Pattern.Collapse();
                return;
            case "select":
                element.Patterns.SelectionItem.Pattern.Select();
                return;
            case "toggle":
                element.Patterns.Toggle.Pattern.Toggle();
                return;
            default:
                throw new RpcException(-32602, $"Unknown step action {step.Action}");
        }
    }

    private static AutomationElement Find(Window root, Step step, int timeoutMs, Func<string?, Window> findWindow)
    {
        if (step.AutomationId is null && step.Name is null)
            throw new RpcException(-32602, $"Step {step.Action} needs automationId or name");
        var sw = Stopwatch.StartNew();
        while (true)
        {
            // Search the root window first, then any window of the process (dialogs).
            foreach (var w in new[] { root }.Concat(SafeOthers(findWindow)))
            {
                var found = w.FindFirstDescendant(cf =>
                {
                    FlaUI.Core.Conditions.ConditionBase c = step.AutomationId is not null ? cf.ByAutomationId(step.AutomationId) : cf.ByName(step.Name!);
                    if (step.ControlType is not null && Enum.TryParse<ControlType>(step.ControlType, true, out var ct)) c = c.And(cf.ByControlType(ct));
                    return c;
                });
                if (found is not null) return found;
            }
            if (sw.ElapsedMilliseconds > timeoutMs)
                throw new RpcException(-32004, $"Element {step.AutomationId ?? step.Name} not found for step {step.Action}");
            Thread.Sleep(200);
        }
    }

    private static IEnumerable<Window> SafeOthers(Func<string?, Window> findWindow)
    {
        Window? w = null;
        try { w = findWindow(null); } catch { /* none */ }
        return w is null ? [] : [w];
    }

    private static VirtualKeyShort ParseKey(string key)
    {
        var k = key.Trim().ToUpperInvariant() switch
        {
            "ESC" or "ESCAPE" => "ESCAPE",
            "ENTER" or "RETURN" => "ENTER",
            "SPACE" => "SPACE",
            "TAB" => "TAB",
            "UP" or "ARROWUP" => "UP",
            "DOWN" or "ARROWDOWN" => "DOWN",
            "LEFT" or "ARROWLEFT" => "LEFT",
            "RIGHT" or "ARROWRIGHT" => "RIGHT",
            var other => other,
        };
        return Enum.TryParse<VirtualKeyShort>(k, true, out var v) ? v : throw new RpcException(-32602, $"Unknown key {key}");
    }
}
