# Fixture: WPF

A WPF window with known UI Automation problems:

| Problem | Source | Expected rule |
|---|---|---|
| Icon-only button without a name | `MainWindow.xaml`, `SaveButton` | Name property rules (e.g. `NameNotNull`) |
| Second icon-only button, no `x:Name` | `MainWindow.xaml` | Name property rules |
| Text box whose label is not linked | `MainWindow.xaml`, `TitleBox` | Name property rules |

```sh
dotnet build fixtures/wpf/A11yFixture.Wpf.csproj
```

The exact rule ids come from Axe.Windows; run a scan to see them. Scanning needs an
interactive desktop session.
