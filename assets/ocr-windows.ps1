param([Parameter(Mandatory = $true)][string]$ImagePath)
$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch { }
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await-WinRt($operation, $resultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($resultType)
  $netTask = $asTask.Invoke($null, @($operation))
  if (-not $netTask.Wait(8000)) { throw "Windows OCR operation timed out after 8000 ms" }
  $netTask.Result
}
$tempCopy = Join-Path $env:TEMP ('deepdive-ocr-' + [guid]::NewGuid().ToString('N') + '.img')
try {
  Copy-Item -LiteralPath $ImagePath -Destination $tempCopy -Force
  $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tempCopy)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) {
      [Console]::Out.WriteLine('{"ok":false,"error":{"message":"No Windows OCR recognizer is installed for the user profile languages"}}')
      exit 0
    }
    $result = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    $lineCount = 0
    foreach ($line in $result.Lines) {
      $lineCount += 1
      if ($lineCount -gt 300) { break }
      $words = @()
      $minX = [double]::PositiveInfinity
      $minY = [double]::PositiveInfinity
      $maxX = [double]::NegativeInfinity
      $maxY = [double]::NegativeInfinity
      $wordCount = 0
      foreach ($word in $line.Words) {
        $wordCount += 1
        if ($wordCount -gt 80) { break }
        $rect = $word.BoundingRect
        $x = [double]$rect.X
        $y = [double]$rect.Y
        $w = [double]$rect.Width
        $h = [double]$rect.Height
        $words += [ordered]@{ text = [string]$word.Text; x = [math]::Round($x, 2); y = [math]::Round($y, 2); width = [math]::Round($w, 2); height = [math]::Round($h, 2) }
        if ($x -lt $minX) { $minX = $x }
        if ($y -lt $minY) { $minY = $y }
        if (($x + $w) -gt $maxX) { $maxX = $x + $w }
        if (($y + $h) -gt $maxY) { $maxY = $y + $h }
      }
      if ($words.Count -eq 0) { continue }
      $lines += [ordered]@{
        text = [string]$line.Text
        x = [math]::Round($minX, 2)
        y = [math]::Round($minY, 2)
        width = [math]::Round(($maxX - $minX), 2)
        height = [math]::Round(($maxY - $minY), 2)
        words = $words
      }
    }
    $output = [ordered]@{
      ok = $true
      language = [string]$engine.RecognizerLanguage.LanguageTag
      width = [int]$bitmap.PixelWidth
      height = [int]$bitmap.PixelHeight
      lines = $lines
    }
    [Console]::Out.WriteLine(($output | ConvertTo-Json -Compress -Depth 7))
  } finally {
    $stream.Dispose()
  }
} catch {
  $e = $_.Exception
  while ($e.InnerException) { $e = $e.InnerException }
  $message = [string]$e.Message
  $escaped = $message.Replace('\', '\\').Replace('"', '\"').Replace("`r", ' ').Replace("`n", ' ')
  [Console]::Out.WriteLine('{"ok":false,"error":{"message":"' + $escaped + '"}}')
  exit 0
} finally {
  if (Test-Path -LiteralPath $tempCopy) { Remove-Item -LiteralPath $tempCopy -Force -ErrorAction SilentlyContinue }
}
