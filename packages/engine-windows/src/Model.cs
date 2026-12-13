namespace A11yFixup.Win;

internal sealed record LaunchParams(string? Exe, string[]? Args, string? Aumid, int? WaitMs);

internal sealed record KillParams(int ProcessId);

internal sealed record Step(
    string Action,
    string? AutomationId,
    string? Name,
    string? ControlType,
    string? Text,
    string? TextFromEnv,
    string? Key,
    int? Ms);

internal sealed record ScanParams(
    int ProcessId,
    string? WindowTitle,
    Step[]? Steps,
    string? State,
    string? OutputDir,
    string? ScanId,
    string[]? Rules);

internal sealed record WinElement(
    string? Name,
    string? AutomationId,
    string? ControlType,
    string? LocalizedControlType,
    string? ClassName,
    string? FrameworkId,
    string? BoundingRectangle,
    string? Path,
    string? HelpText);

internal sealed record WinScanError(
    string RuleId,
    string Description,
    string? HowToFix,
    string? Standard,
    int? PropertyId,
    WinElement Element);

internal sealed record WindowInfo(string Title, long Handle, int ProcessId);

internal sealed record EngineInfo(string Name, string Version);

internal sealed record WinScanResult(
    EngineInfo Engine,
    WindowInfo Window,
    string? State,
    string? A11ytestPath,
    IReadOnlyList<WinScanError> Errors,
    string? Error);
