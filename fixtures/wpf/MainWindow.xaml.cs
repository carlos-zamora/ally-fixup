using System.Windows;

namespace A11yFixture.Wpf;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
    }

    private void OnSave(object sender, RoutedEventArgs e)
    {
        Title = "Fixture Notes (saved)";
    }
}
