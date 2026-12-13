# Fixture: WinForms

A WinForms form with known UI Automation problems. In WinForms the UIA
`AutomationId` is the control's `Name`, so findings map to `MainForm.Designer.cs`
with high confidence.

| Problem | Source |
|---|---|
| Image-only button with no text or `AccessibleName` | `refreshButton` |
| Text box with no label or `AccessibleName` | `searchBox` |

```sh
dotnet build fixtures/winforms/A11yFixture.WinForms.csproj
```
