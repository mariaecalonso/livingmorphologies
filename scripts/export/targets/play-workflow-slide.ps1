param([string]$Deck, [string]$Evidence, [string]$Delays = "400,1600,3200,5600,8200", [string]$ReturnDelays = "")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class LmShot {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  public static IntPtr FindTitle(string token) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, sb.Capacity);
      if (sb.ToString().IndexOf(token, StringComparison.OrdinalIgnoreCase) >= 0) found = h;
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Titles() {
    var lines = new StringBuilder();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, sb.Capacity);
      if (sb.Length > 0) lines.AppendLine(h.ToInt64() + " " + sb);
      return true;
    }, IntPtr.Zero);
    return lines.ToString();
  }
}
"@
[void][LmShot]::SetProcessDPIAware()
$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1
$pres = $ppt.Presentations.Open($Deck, $true, $false, $true)
try {
  $pres.SlideShowSettings.ShowType = 2
  $pres.SlideShowSettings.AdvanceMode = 1
  $null = $pres.SlideShowSettings.Run()
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Milliseconds 800
  $hwnd = [LmShot]::FindTitle("PowerPoint Slide Show")
  if ($hwnd -eq [IntPtr]::Zero) {
    $titles = [LmShot]::Titles()
    Set-Content -Path (Join-Path $Evidence "windows.txt") -Value $titles
    throw "No slideshow window. Titles written to windows.txt"
  }
  $window = $pres.SlideShowWindow
  try {
    $window.Left = 20
    $window.Top = 20
    $window.Width = 960
    $window.Height = 280
    Start-Sleep -Milliseconds 300
  } catch {}
  $rect = New-Object LmShot+RECT
  [void][LmShot]::GetClientRect($hwnd, [ref]$rect)
  $origin = New-Object LmShot+POINT
  [void][LmShot]::ClientToScreen($hwnd, [ref]$origin)
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  if ($width -lt 50 -or $height -lt 50) { throw "Slideshow client is ${width}x${height}" }
  [void][LmShot]::SetForegroundWindow($hwnd)
  $shots = @()
  foreach ($delay in ($Delays.Split(",") | ForEach-Object { [int]$_ })) {
    $remaining = $delay - $clock.ElapsedMilliseconds
    if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
    $hwnd = [LmShot]::FindTitle("PowerPoint Slide Show")
    if ($hwnd -eq [IntPtr]::Zero) { throw "Slideshow window closed before ${delay}ms" }
    $bmp = New-Object System.Drawing.Bitmap $width, $height
    $graphics = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $graphics.GetHdc()
    $printed = [LmShot]::PrintWindow($hwnd, $hdc, 2)
    $graphics.ReleaseHdc($hdc)
    if (-not $printed) { $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bmp.Size) }
    $file = Join-Path $Evidence ("slideshow-{0}.png" -f $delay)
    $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bmp.Dispose()
    $shots += $file
  }
  $returned = @()
  if ($ReturnDelays -ne "") {
    $view = $pres.SlideShowWindow.View
    if ($null -eq $view) { throw "Slideshow ended before the return check" }
    $view.GotoSlide(2, $true)
    Start-Sleep -Milliseconds 1500
    $view.GotoSlide(1, $true)
    $returnClock = [System.Diagnostics.Stopwatch]::StartNew()
    foreach ($delay in ($ReturnDelays.Split(",") | ForEach-Object { [int]$_ })) {
      $remaining = $delay - $returnClock.ElapsedMilliseconds
      if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
      $hwnd = [LmShot]::FindTitle("PowerPoint Slide Show")
      if ($hwnd -eq [IntPtr]::Zero) { throw "Slideshow window closed before return ${delay}ms" }
      $bmp = New-Object System.Drawing.Bitmap $width, $height
      $graphics = [System.Drawing.Graphics]::FromImage($bmp)
      $hdc = $graphics.GetHdc()
      $printed = [LmShot]::PrintWindow($hwnd, $hdc, 2)
      $graphics.ReleaseHdc($hdc)
      if (-not $printed) { $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bmp.Size) }
      $file = Join-Path $Evidence ("return-{0}.png" -f $delay)
      $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
      $graphics.Dispose()
      $bmp.Dispose()
      $returned += $file
    }
  }
  [pscustomobject]@{
    mode = "windowed slideshow"
    slideWidth = [double]$pres.PageSetup.SlideWidth
    slideHeight = [double]$pres.PageSetup.SlideHeight
    client = [pscustomobject]@{ x = $origin.X; y = $origin.Y; w = $width; h = $height }
    shots = $shots
    returned = $returned
  } | ConvertTo-Json -Depth 5
} finally {
  try { $pres.SlideShowWindow.View.Exit() } catch {}
  try { $pres.Close() } catch {}
  try { $ppt.Quit() } catch {}
}
