param(
  [string]$Deck,
  [string]$Background,
  [string]$GifA,
  [string]$GifB,
  [string]$Evidence,
  [double]$Ax, [double]$Ay, [double]$Aw, [double]$Ah,
  [double]$Bx, [double]$By, [double]$Bw, [double]$Bh
)
$ErrorActionPreference = "Stop"
$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1
$pres = $ppt.Presentations.Add()
try {
  $pres.PageSetup.SlideWidth = 960
  $pres.PageSetup.SlideHeight = 280
  $slide = $pres.Slides.Add(1, 12)
  foreach ($shape in @($slide.Shapes)) { $shape.Delete() }
  $back = $slide.Shapes.AddPicture($Background, 0, -1, 0, 0, 960, 280)
  $back.Name = "Background"
  $first = $slide.Shapes.AddPicture($GifA, 0, -1, $Ax, $Ay, $Aw, $Ah)
  $first.Name = "wf-film-research"
  $second = $slide.Shapes.AddPicture($GifB, 0, -1, $Bx, $By, $Bw, $Bh)
  $second.Name = "wf-film-generative"
  if (Test-Path $Deck) { Remove-Item $Deck -Force }
  $pres.SaveAs($Deck, 24)
  $pres.Close()
  $pres = $ppt.Presentations.Open($Deck, $false, $false, $true)
  $shapes = @()
  foreach ($shape in $pres.Slides.Item(1).Shapes) {
    $link = ""
    try { $link = [string]$shape.LinkFormat.SourceFullName } catch { $link = "" }
    $shapes += [pscustomobject]@{
      Name = [string]$shape.Name
      Type = [int]$shape.Type
      Link = $link
      Left = [double]$shape.Left
      Top = [double]$shape.Top
      Width = [double]$shape.Width
      Height = [double]$shape.Height
    }
  }
  $pres.SlideShowSettings.ShowType = 2
  $pres.SlideShowSettings.AdvanceMode = 1
  $null = $pres.SlideShowSettings.Run()
  Start-Sleep -Milliseconds 600
  $window = $pres.SlideShowWindow
  $window.Left = 20
  $window.Top = 20
  $window.Width = 960
  $window.Height = 280
  Start-Sleep -Milliseconds 500
  Add-Type -AssemblyName System.Drawing
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LmSlideShot2 {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
}
"@
  $hwnd = [IntPtr]$window.HWND
  $rect = New-Object LmSlideShot2+RECT
  [void][LmSlideShot2]::GetClientRect($hwnd, [ref]$rect)
  $origin = New-Object LmSlideShot2+POINT
  [void][LmSlideShot2]::ClientToScreen($hwnd, [ref]$origin)
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  $shots = @()
  foreach ($delay in @(400, 1600, 3200, 5600, 8200)) {
    Start-Sleep -Milliseconds 700
    $bmp = New-Object System.Drawing.Bitmap $width, $height
    $graphics = [System.Drawing.Graphics]::FromImage($bmp)
    $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bmp.Size)
    $file = Join-Path $Evidence ("slideshow-{0}.png" -f $delay)
    $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bmp.Dispose()
    $shots += $file
  }
  [pscustomobject]@{
    mode = "windowed slideshow"
    slideWidth = [double]$pres.PageSetup.SlideWidth
    slideHeight = [double]$pres.PageSetup.SlideHeight
    client = [pscustomobject]@{ x = $origin.X; y = $origin.Y; w = $width; h = $height }
    shapes = $shapes
    shots = $shots
  } | ConvertTo-Json -Depth 5
} finally {
  try { $pres.SlideShowWindow.View.Exit() } catch {}
  try { $pres.Close() } catch {}
  $ppt.Quit()
}
