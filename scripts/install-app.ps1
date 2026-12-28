# One-line installer for the bside desktop app (Windows):
#   irm https://raw.githubusercontent.com/002love/bside/main/scripts/install-app.ps1 | iex
#
# Optional environment variables:
#   $env:BSIDE_VERSION  Release tag to install (e.g. v0.53.1). Defaults to latest release.
#   $env:BSIDE_NO_OPEN  Set to 1 to skip launching bside after install.

& {
    $ErrorActionPreference = 'Stop'
    # Disable the PowerShell 5.1 progress bar, which makes multi-megabyte downloads much slower.
    $ProgressPreference = 'SilentlyContinue'

    if (-not [Environment]::Is64BitOperatingSystem) {
        throw "bside requires 64-bit Windows (x64 or ARM64)."
    }

    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {
        # Ignore on newer PowerShell / .NET runtimes where TLS 1.2+ is managed automatically.
    }

    $Repo = '002love/bside'

    function Resolve-BsideVersion {
        if ($env:BSIDE_VERSION) {
            $ver = $env:BSIDE_VERSION.Trim()
            if ($ver -notmatch '^v?[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$') {
                throw "Invalid BSIDE_VERSION '$ver' (expected a version like v0.53.1)."
            }
            if ($ver -notmatch '^v') {
                $ver = "v$ver"
            }
            return $ver
        }

        $apiUrl = "https://api.github.com/repos/$Repo/releases/latest"
        $headers = @{
            'Accept'     = 'application/vnd.github+json'
            'User-Agent' = 'bside-installer'
        }
        $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers
        if (-not $release.tag_name) {
            throw "Could not determine latest release tag from $apiUrl"
        }
        return $release.tag_name
    }

    function Verify-Sha256Checksum {
        param(
            [Parameter(Mandatory = $true)][string]$FilePath,
            [Parameter(Mandatory = $true)][string]$FileName,
            [Parameter(Mandatory = $true)][string]$SumsPath
        )

        $expectedHash = $null
        foreach ($line in Get-Content -Path $SumsPath) {
            $trimmed = $line.Trim()
            if (-not $trimmed) { continue }
            if ($trimmed -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
                $hash = $Matches[1].ToLowerInvariant()
                $file = $Matches[2].Trim()
                if ($file -eq $FileName) {
                    $expectedHash = $hash
                    break
                }
            }
        }

        if (-not $expectedHash) {
            throw "Checksum for $FileName not found in SHA256SUMS.txt"
        }

        $actualHash = (Get-FileHash -Path $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {
            throw "SHA256 checksum mismatch for $FileName (expected $expectedHash, got $actualHash)"
        }
    }

    $tag = Resolve-BsideVersion
    $installerName = "bside-$tag-x86_64-windows-setup.exe"
    $baseUrl = "https://github.com/$Repo/releases/download/$tag"
    $installerUrl = "$baseUrl/$installerName"
    $sumsUrl = "$baseUrl/SHA256SUMS.txt"

    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("bside-app-install-" + [System.Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

    try {
        Write-Host "Installing bside desktop app $tag (x86_64-windows)..."

        $installerPath = Join-Path $tempDir $installerName
        $sumsPath = Join-Path $tempDir 'SHA256SUMS.txt'

        Write-Host "Downloading $installerName..."
        Invoke-WebRequest -Uri $installerUrl -OutFile $installerPath -UseBasicParsing
        Invoke-WebRequest -Uri $sumsUrl -OutFile $sumsPath -UseBasicParsing

        Write-Host "Verifying SHA256 checksum..."
        Verify-Sha256Checksum -FilePath $installerPath -FileName $installerName -SumsPath $sumsPath

        # Clear Mark-of-the-Web if present so Windows skips browser-download warnings.
        Unblock-File -Path $installerPath -ErrorAction SilentlyContinue

        Write-Host "Running installer..."
        $proc = Start-Process -FilePath $installerPath -ArgumentList '/S' -Wait -PassThru
        if ($proc.ExitCode -ne 0) {
            throw "Installer exited with code $($proc.ExitCode)."
        }

        Write-Host ""
        Write-Host "Installed bside $tag."

        $machineInstall = Join-Path $env:ProgramFiles 'bside'
        if (Test-Path -Path $machineInstall) {
            Write-Host "Note: an older per-machine (.msi) installation was found in $machineInstall. You can remove it from Settings -> Apps."
        }

        if ($env:BSIDE_NO_OPEN -ne '1') {
            $candidates = @(
                (Join-Path $env:LOCALAPPDATA 'bside\bside-desktop.exe'),
                (Join-Path $env:LOCALAPPDATA 'bside\bside.exe')
            )
            $appExe = $candidates | Where-Object { Test-Path -Path $_ } | Select-Object -First 1
            if ($appExe) {
                Write-Host "Opening bside..."
                Start-Process -FilePath $appExe
            } else {
                Write-Host "Open bside from the Start menu."
            }
        }
    } finally {
        if (Test-Path -Path $tempDir) {
            Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
