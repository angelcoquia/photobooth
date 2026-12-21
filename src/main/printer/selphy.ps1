# PhotoBooth Windows print helper.
# Called as: powershell -NoProfile -ExecutionPolicy Bypass -STA -File selphy.ps1 -JobFile job.json
# Writes one JSON object per line to stdout (progress / warnings / done / error).
#
# job.json fields:
#   action      : print | status | papers
#   printer     : Windows printer name
#   image       : absolute path to JPEG/PNG
#   docName     : spooler document name (used to track the job)
#   engine      : gdi (System.Drawing) | xps (WPF PrintTicket: can request borderless explicitly)
#   borderless  : true/false
#   paperMatch  : optional exact paper name
#   scalePercent, offsetXmm, offsetYmm : calibration
#   timeoutSec  : max seconds to wait for the job to leave the queue
param([Parameter(Mandatory = $true)][string]$JobFile)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Emit($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}

function Escape-Wql([string]$s) { return $s.Replace('\', '\\').Replace("'", "\'") }

$ErrorStates = @{ 0 = 'Unknown'; 1 = 'Other'; 2 = 'No error'; 3 = 'Low paper'; 4 = 'No paper'; 5 = 'Low ink'; 6 = 'No ink';
  7 = 'Door open'; 8 = 'Jammed'; 9 = 'Offline'; 10 = 'Service requested'; 11 = 'Output bin full' }
$PrinterStatuses = @{ 1 = 'Other'; 2 = 'Unknown'; 3 = 'Idle'; 4 = 'Printing'; 5 = 'Warming up'; 6 = 'Stopped'; 7 = 'Offline' }

function Get-PrinterState([string]$name) {
  $p = Get-CimInstance -ClassName Win32_Printer -Filter ("Name='" + (Escape-Wql $name) + "'") -ErrorAction SilentlyContinue
  if (-not $p) { return @{ found = $false; message = 'Printer not found in Windows' } }
  $err = [int]$p.DetectedErrorState
  $st = [int]$p.PrinterStatus
  $problem = $null
  if ($p.WorkOffline) { $problem = 'Printer is offline (check USB cable and that the SELPHY is on)' }
  elseif ($err -in 4, 6, 7, 8, 9, 10) { $problem = $ErrorStates[$err] }
  elseif ($st -in 6, 7) { $problem = $PrinterStatuses[$st] }
  $jobs = @(Get-CimInstance -ClassName Win32_PrintJob -ErrorAction SilentlyContinue | Where-Object { $_.Name.StartsWith($name + ',') })
  return @{
    found = $true; workOffline = [bool]$p.WorkOffline; printerStatus = $PrinterStatuses[$st]; errorState = $ErrorStates[$err]
    problem = $problem; queued = $jobs.Count
    jobStatuses = @($jobs | ForEach-Object { [string]$_.JobStatus })
  }
}

function Select-Paper($settings, $job) {
  $sizes = @($settings.PaperSizes)
  if ($job.paperMatch) {
    $m = $sizes | Where-Object { $_.PaperName -eq $job.paperMatch } | Select-Object -First 1
    if ($m) { return $m }
  }
  # Width/Height are in 1/100 inch. 100 x 148 mm = 394 x 583.
  $cands = @($sizes | Where-Object { ([math]::Abs([math]::Min($_.Width, $_.Height) - 394) -le 12) -and ([math]::Abs([math]::Max($_.Width, $_.Height) - 583) -le 20) })
  if ($cands.Count -eq 0) { $cands = @($sizes | Where-Object { $_.PaperName -match 'post\s*card|100\s*x\s*148|4\s*x\s*6|10\s*x\s*15|KP-?108|KP-?36|\b4R\b' }) }
  if ($cands.Count -eq 0) { $cands = @($sizes | Where-Object { ([math]::Abs([math]::Min($_.Width, $_.Height) - 400) -le 15) -and ([math]::Abs([math]::Max($_.Width, $_.Height) - 600) -le 20) }) }
  if ($cands.Count -eq 0) { return $null }
  if ($job.borderless) {
    $b = $cands | Where-Object { $_.PaperName -match 'borderless|no\s*border|full\s*bleed|randlos' } | Select-Object -First 1
    if ($b) { return $b }
  }
  $nb = $cands | Where-Object { $_.PaperName -notmatch 'borderless' } | Select-Object -First 1
  if ($nb) { return $nb }
  return $cands[0]
}

function Print-Gdi($job) {
  Add-Type -AssemblyName System.Drawing
  $script:img = [System.Drawing.Image]::FromFile($job.image)
  try {
    $pd = New-Object System.Drawing.Printing.PrintDocument
    $pd.PrinterSettings.PrinterName = $job.printer
    if (-not $pd.PrinterSettings.IsValid) { throw "Printer '$($job.printer)' not found" }
    $pd.DocumentName = $job.docName
    # StandardPrintController = no "Printing page 1..." popup window
    $pd.PrintController = New-Object System.Drawing.Printing.StandardPrintController
    $pd.PrinterSettings.Copies = 1
    $paper = Select-Paper $pd.PrinterSettings $job
    if ($paper) {
      $pd.DefaultPageSettings.PaperSize = $paper
      Emit @{ type = 'info'; message = "Paper: $($paper.PaperName) ($($paper.Width)x$($paper.Height))" }
    } else {
      Emit @{ type = 'warning'; message = 'No 100x148mm (postcard) paper size found in the driver; using printer default' }
    }
    $pd.DefaultPageSettings.Landscape = $false
    $pd.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
    $pd.OriginAtMargins = $false
    $script:job = $job
    $script:rotated = $false
    $pd.add_PrintPage({
        param($src, $e)
        $g = $e.Graphics
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $pw = [double]$e.PageBounds.Width
        $ph = [double]$e.PageBounds.Height
        $im = $script:img
        if (-not $script:rotated -and (($im.Width -gt $im.Height) -ne ($pw -gt $ph))) {
          $im.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone)
          $script:rotated = $true
        }
        $scale = [double]$script:job.scalePercent / 100.0
        if ($scale -le 0) { $scale = 1 }
        $s = [math]::Max($pw / $im.Width, $ph / $im.Height) * $scale
        $dw = $im.Width * $s
        $dh = $im.Height * $s
        $ox = [double]$script:job.offsetXmm / 25.4 * 100
        $oy = [double]$script:job.offsetYmm / 25.4 * 100
        # Graphics origin is the printable-area corner; shift by the hard margins so we fill the whole sheet.
        $dx = ($pw - $dw) / 2 - $e.PageSettings.HardMarginX + $ox
        $dy = ($ph - $dh) / 2 - $e.PageSettings.HardMarginY + $oy
        $g.DrawImage($im, [single]$dx, [single]$dy, [single]$dw, [single]$dh)
        $e.HasMorePages = $false
      })
    $pd.Print()
  } finally {
    $script:img.Dispose()
  }
}

function Print-Xps($job) {
  Add-Type -AssemblyName PresentationCore, PresentationFramework, ReachFramework, System.Printing, WindowsBase
  $server = New-Object System.Printing.LocalPrintServer
  $types = [System.Printing.EnumeratedPrintQueueTypes[]]@('Local', 'Connections')
  $q = $server.GetPrintQueues($types) | Where-Object { $_.FullName -eq $job.printer -or $_.Name -eq $job.printer } | Select-Object -First 1
  if (-not $q) { throw "Printer '$($job.printer)' not found" }
  $base = $q.UserPrintTicket
  if (-not $base) { $base = $q.DefaultPrintTicket }
  $ticket = $base.Clone()
  $caps = $q.GetPrintCapabilities($ticket)
  # PageMediaSize is in 1/96 inch: 100mm = 377.95, 148mm = 559.37
  $ms = $caps.PageMediaSizeCapability | Where-Object { $_.Width -and $_.Height -and ([math]::Abs([math]::Min($_.Width, $_.Height) - 377.95) -lt 8) -and ([math]::Abs([math]::Max($_.Width, $_.Height) - 559.37) -lt 12) } | Select-Object -First 1
  if ($ms) { $ticket.PageMediaSize = $ms; Emit @{ type = 'info'; message = "Media: $($ms.PageMediaSizeName)" } }
  else { Emit @{ type = 'warning'; message = 'No 100x148mm media found; using printer default' } }
  if ($job.borderless) {
    if ($caps.PageBorderlessCapability -contains [System.Printing.PageBorderless]::Borderless) { $ticket.PageBorderless = [System.Printing.PageBorderless]::Borderless }
    else { Emit @{ type = 'warning'; message = 'Driver does not report a borderless option; set it in Printing Preferences' } }
  }
  $ticket.PageOrientation = [System.Printing.PageOrientation]::Portrait
  $ticket.CopyCount = 1
  $res = $q.MergeAndValidatePrintTicket($base, $ticket)
  $t = $res.ValidatedPrintTicket
  $w = [double]$t.PageMediaSize.Width
  $h = [double]$t.PageMediaSize.Height
  if (-not $w -or -not $h) { $w = 377.95; $h = 559.37 }

  $bmp = New-Object System.Windows.Media.Imaging.BitmapImage
  $bmp.BeginInit()
  $bmp.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
  $bmp.UriSource = New-Object System.Uri($job.image)
  $bmp.EndInit()
  $src = $bmp
  if (($bmp.PixelWidth -gt $bmp.PixelHeight) -ne ($w -gt $h)) {
    $src = New-Object System.Windows.Media.Imaging.TransformedBitmap($bmp, (New-Object System.Windows.Media.RotateTransform(90)))
  }
  $scale = [double]$job.scalePercent / 100.0
  if ($scale -le 0) { $scale = 1 }
  $s = [math]::Max($w / $src.PixelWidth, $h / $src.PixelHeight) * $scale
  $dw = $src.PixelWidth * $s
  $dh = $src.PixelHeight * $s
  $dx = ($w - $dw) / 2 + [double]$job.offsetXmm / 25.4 * 96
  $dy = ($h - $dh) / 2 + [double]$job.offsetYmm / 25.4 * 96
  $dv = New-Object System.Windows.Media.DrawingVisual
  $dc = $dv.RenderOpen()
  $dc.DrawImage($src, (New-Object System.Windows.Rect($dx, $dy, $dw, $dh)))
  $dc.Close()
  $q.CurrentJobSettings.Description = $job.docName
  $writer = [System.Printing.PrintQueue]::CreateXpsDocumentWriter($q)
  $writer.Write($dv, $t)
}

function Wait-PrintJob($job) {
  $deadline = (Get-Date).AddSeconds([int]$job.timeoutSec)
  $start = Get-Date
  $seen = $false
  $lastStatus = ''
  while ((Get-Date) -lt $deadline) {
    $pj = Get-CimInstance -ClassName Win32_PrintJob -ErrorAction SilentlyContinue |
      Where-Object { $_.Name.StartsWith($job.printer + ',') -and $_.Document -eq $job.docName } | Select-Object -First 1
    if (-not $pj) {
      if ($seen -or ((Get-Date) - $start).TotalSeconds -gt 8) { Emit @{ type = 'done' }; return }
    } else {
      $seen = $true
      $status = [string]$pj.JobStatus
      if ($status -ne $lastStatus) { Emit @{ type = 'progress'; status = $status }; $lastStatus = $status }
    }
    $state = Get-PrinterState $job.printer
    if ($state.problem) { Emit @{ type = 'warning'; message = $state.problem } }
    elseif ($pj -and ([string]$pj.JobStatus -match 'Error|Offline|Paper|Blocked|Intervention|Paused')) { Emit @{ type = 'warning'; message = "Job: $($pj.JobStatus)" } }
    Start-Sleep -Milliseconds 1500
  }
  Emit @{ type = 'timeout'; message = 'Print job did not finish in time' }
  exit 2
}

try {
  $job = Get-Content -Raw -LiteralPath $JobFile -Encoding UTF8 | ConvertFrom-Json
  switch ($job.action) {
    'status' { Emit (@{ type = 'status' } + (Get-PrinterState $job.printer)); exit 0 }
    'papers' {
      Add-Type -AssemblyName System.Drawing
      $ps = New-Object System.Drawing.Printing.PrinterSettings
      $ps.PrinterName = $job.printer
      Emit @{ type = 'papers'; papers = @($ps.PaperSizes | ForEach-Object { @{ name = $_.PaperName; w = $_.Width; h = $_.Height } }) }
      exit 0
    }
    default {
      if ($job.engine -eq 'xps') { Print-Xps $job } else { Print-Gdi $job }
      Emit @{ type = 'spooled' }
      Wait-PrintJob $job
      exit 0
    }
  }
} catch {
  Emit @{ type = 'error'; message = $_.Exception.Message }
  exit 1
}
