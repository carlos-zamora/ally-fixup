namespace A11yFixture.WinForms;

partial class MainForm
{
    private System.ComponentModel.IContainer? components = null;

    protected override void Dispose(bool disposing)
    {
        if (disposing && (components != null))
        {
            components.Dispose();
        }
        base.Dispose(disposing);
    }

    private void InitializeComponent()
    {
        this.refreshButton = new System.Windows.Forms.Button();
        this.searchBox = new System.Windows.Forms.TextBox();
        this.logoPicture = new System.Windows.Forms.PictureBox();
        ((System.ComponentModel.ISupportInitialize)(this.logoPicture)).BeginInit();
        this.SuspendLayout();
        //
        // refreshButton: known violation, image-only button with no text or AccessibleName
        //
        this.refreshButton.Location = new System.Drawing.Point(12, 12);
        this.refreshButton.Name = "refreshButton";
        this.refreshButton.Size = new System.Drawing.Size(32, 32);
        this.refreshButton.TabIndex = 0;
        this.refreshButton.UseVisualStyleBackColor = true;
        //
        // searchBox: known violation, no label and no AccessibleName
        //
        this.searchBox.Location = new System.Drawing.Point(56, 16);
        this.searchBox.Name = "searchBox";
        this.searchBox.Size = new System.Drawing.Size(200, 23);
        this.searchBox.TabIndex = 1;
        //
        // logoPicture
        //
        this.logoPicture.Location = new System.Drawing.Point(12, 56);
        this.logoPicture.Name = "logoPicture";
        this.logoPicture.Size = new System.Drawing.Size(64, 64);
        this.logoPicture.BackColor = System.Drawing.Color.SteelBlue;
        this.logoPicture.TabStop = false;
        //
        // MainForm
        //
        this.ClientSize = new System.Drawing.Size(320, 160);
        this.Controls.Add(this.refreshButton);
        this.Controls.Add(this.searchBox);
        this.Controls.Add(this.logoPicture);
        this.Name = "MainForm";
        this.Text = "Fixture Search";
        ((System.ComponentModel.ISupportInitialize)(this.logoPicture)).EndInit();
        this.ResumeLayout(false);
        this.PerformLayout();
    }

    private System.Windows.Forms.Button refreshButton = null!;
    private System.Windows.Forms.TextBox searchBox = null!;
    private System.Windows.Forms.PictureBox logoPicture = null!;
}
