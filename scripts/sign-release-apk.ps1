param(
  [string]$SignDir = "",
  [string]$SdkDir = "",
  [string]$JavaHome = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$oldJavaHome = $env:JAVA_HOME
$oldPath = $env:Path

Push-Location -LiteralPath $repoRoot
try {
  $pkg = Get-Content -LiteralPath "package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
  $version = [string]$pkg.version
  $unsigned = "android\app\build\outputs\apk\release\app-release-unsigned.apk"
  $outVer = "release\NAI5-Artist-Roller-v$version.apk"
  $outLatest = "release\NAI5-Artist-Roller-android.apk"
  if (-not $SignDir) {
    $defaultSignDir = Join-Path $env:LOCALAPPDATA "NAI5-Artist-Roller\signing"
    if (Test-Path -LiteralPath (Join-Path $defaultSignDir "nai5-release.p12")) {
      $SignDir = $defaultSignDir
    } else {
      $pkgRoot = Join-Path $env:LOCALAPPDATA "Packages"
      $virtualized = Get-ChildItem -LiteralPath $pkgRoot -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName "LocalCache\Local\NAI5-Artist-Roller\signing" } |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ "nai5-release.p12") } |
        Select-Object -First 1
      $SignDir = if ($virtualized) { $virtualized } else { $defaultSignDir }
    }
  }
  $ks = Join-Path $SignDir "nai5-release.p12"
  $dpapiPath = Join-Path $SignDir "password.dpapi"

  if (-not (Test-Path -LiteralPath $unsigned)) {
    throw "Unsigned release APK not found: $unsigned"
  }
  if (-not (Test-Path -LiteralPath $ks)) {
    throw "Keystore not found: $ks"
  }
  if (-not (Test-Path -LiteralPath $dpapiPath)) {
    throw "Password file not found: $dpapiPath"
  }

  if (-not $JavaHome) {
    $jdkRoot = Join-Path (Split-Path -Parent $repoRoot) ".toolchains\jdk21"
    $localJdk = Get-ChildItem -LiteralPath $jdkRoot -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name |
      Select-Object -Last 1
    if ($localJdk) {
      $JavaHome = $localJdk.FullName
    } elseif ($env:JAVA_HOME) {
      $JavaHome = $env:JAVA_HOME
    }
  }
  if (-not $JavaHome -or -not (Test-Path -LiteralPath (Join-Path $JavaHome "bin\java.exe"))) {
    throw "JDK 21 not found. Pass -JavaHome <path>."
  }

  if (-not $SdkDir) {
    $candidateSdk = Join-Path (Split-Path -Parent $repoRoot) "Areada-main\.android-sdk"
    if (Test-Path -LiteralPath $candidateSdk) {
      $SdkDir = $candidateSdk
    } elseif ($env:ANDROID_HOME) {
      $SdkDir = $env:ANDROID_HOME
    }
  }
  $buildTools = Get-ChildItem -LiteralPath (Join-Path $SdkDir "build-tools") -Directory -ErrorAction SilentlyContinue |
    Sort-Object Name |
    Select-Object -Last 1
  if (-not $buildTools) {
    throw "Android build-tools not found. Pass -SdkDir <path>."
  }
  $signer = Join-Path $buildTools.FullName "apksigner.bat"
  $aapt = Join-Path $buildTools.FullName "aapt.exe"

  $env:JAVA_HOME = $JavaHome
  $env:Path = (Join-Path $JavaHome "bin") + ";" + $oldPath

  New-Item -ItemType Directory -Path "release" -Force | Out-Null

  $plain = $null
  try {
    $rawText = [System.IO.File]::ReadAllText($dpapiPath).Trim()
    try {
      $sec = ConvertTo-SecureString -String $rawText
      $cred = New-Object System.Management.Automation.PSCredential "u", $sec
      $plain = $cred.GetNetworkCredential().Password
    } catch {
      Add-Type -AssemblyName System.Security
      $rawBytes = [System.IO.File]::ReadAllBytes($dpapiPath)
      $dec = [System.Security.Cryptography.ProtectedData]::Unprotect(
        $rawBytes,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
      )
      $plain = [System.Text.Encoding]::UTF8.GetString($dec)
    }
    if ([string]::IsNullOrEmpty($plain)) {
      throw "Failed to read keystore password from $dpapiPath"
    }

    $env:APK_STORE_PASSWORD = $plain
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      & $signer sign --ks $ks --ks-type PKCS12 --ks-key-alias nai5-release `
        --ks-pass env:APK_STORE_PASSWORD --v4-signing-enabled false `
        --out $outVer $unsigned
      $signCode = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $prevPref
    }
    if ($signCode -ne 0) {
      throw "apksigner sign failed with exit code $signCode"
    }
  } finally {
    $plain = $null
    Remove-Item Env:APK_STORE_PASSWORD -ErrorAction SilentlyContinue
  }

  Copy-Item -LiteralPath $outVer -Destination $outLatest -Force

  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $report = & $signer verify --verbose --print-certs $outVer 2>&1
    $verifyCode = $LASTEXITCODE
    $badging = & $aapt dump badging $outVer 2>&1
    $aaptCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevPref
  }
  if ($verifyCode -ne 0) {
    $report | ForEach-Object { Write-Host $_ }
    throw "apksigner verify failed with exit code $verifyCode"
  }
  $expected = (Get-Content -LiteralPath "android\release-cert.sha256" -Raw).Trim().ToLowerInvariant()
  $actuals = @(
    $report |
      Where-Object { $_ -match "certificate SHA-256 digest:" } |
      ForEach-Object { ($_ -split ":")[-1].Trim().ToLowerInvariant() } |
      Sort-Object -Unique
  )
  if ($actuals.Count -ne 1 -or $actuals[0] -ne $expected) {
    throw "APK signer digest mismatch! Expected $expected, got $($actuals -join ', ')"
  }
  if ($aaptCode -ne 0) {
    $badging | ForEach-Object { Write-Host $_ }
    throw "aapt dump badging failed with exit code $aaptCode"
  }
  $pkgLine = $badging | Select-Object -First 1
  $debuggable = [bool]($badging | Where-Object { $_ -match "application-debuggable" })
  if ($pkgLine -notlike "package: name='com.kinoshitari.nai5artistroller'*" -or $debuggable) {
    throw "Badging check failed: $pkgLine (debuggable=$debuggable)"
  }

  Write-Host "SIGNED & VERIFIED OK" -ForegroundColor Green
  Write-Host "APK: $(Join-Path $repoRoot $outVer)"
  Write-Host "Copy: $(Join-Path $repoRoot $outLatest)"
  Write-Host "SHA-256: $($actuals[0])"
  Write-Host $pkgLine
  Write-Host "debuggable: $debuggable"
} finally {
  $env:JAVA_HOME = $oldJavaHome
  $env:Path = $oldPath
  Pop-Location
}
