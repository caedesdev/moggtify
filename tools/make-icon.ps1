# Renders the Moggtify app icon from docs/brand/logo.svg into winres/icon-<size>.png
# using headless Edge (or Chrome) with transparent background. Run from the repo root.
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$svgPath = Join-Path $root "docs\brand\logo.svg"
$out = Join-Path $root "winres"
New-Item -ItemType Directory -Force $out | Out-Null

$browser = @(
    "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "C:\Program Files\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $browser) {
    throw "No Chromium browser (Edge or Chrome) found to render docs/brand/logo.svg."
}

$svg = Get-Content $svgPath -Raw -Encoding utf8
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("moggtify-icon-" + [guid]::NewGuid().ToString("N"))
$profile = Join-Path $tmp "profile"
New-Item -ItemType Directory -Force $profile | Out-Null

try {
    foreach ($size in 256, 64, 48, 32, 24, 16) {
        $sized = ($svg -replace 'width="[^"]*"', "width=`"$size`"") -replace 'height="[^"]*"', "height=`"$size`""
        $html = "<!doctype html><html><head><meta charset=`"utf-8`"><style>*{margin:0;padding:0}html,body{width:${size}px;height:${size}px;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style></head><body>$sized</body></html>"
        $htmlFile = Join-Path $tmp "icon-$size.html"
        Set-Content -Path $htmlFile -Value $html -Encoding utf8
        $url = ([System.Uri]$htmlFile).AbsoluteUri
        $target = Join-Path $out "icon-$size.png"
        Start-Process -FilePath $browser -ArgumentList @(
            '--headless=new',
            '--disable-gpu',
            '--hide-scrollbars',
            '--default-background-color=00000000',
            '--force-device-scale-factor=1',
            "--user-data-dir=`"$profile`"",
            "--screenshot=`"$target`"",
            "--window-size=$size,$size",
            $url
        ) -Wait -NoNewWindow | Out-Null
    }
} finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
Write-Output "icons written to $out"
