<#
.SYNOPSIS
    Verifies and installs the signed Interview Coach package matching the native Windows architecture.

.EXAMPLE
    pwsh -NoProfile -File .\scripts\Install-SignedWindowsInstaller.ps1
#>

#Requires -Version 7.0

param(
    [string]$Version = "",
    [string]$ArtifactPath = "",
    [string]$DependencyPath = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $Version) {
    $Version = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
}
$packageVersion = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
if ($Version -ne $packageVersion) {
    throw "Requested version $Version does not match package.json version $packageVersion."
}
$expectedIdentity = "InterviewCoach.App"
$expectedPublisher = "CN=Ahmed Sabbour, O=Ahmed Sabbour, L=Redmond, S=Washington, C=US"
$expectedVersion = "$Version.0"

$nativeArchitecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
$architecture = switch ($nativeArchitecture) {
    "Arm64" { "arm64" }
    "X64" { "x64" }
    default { throw "Native Windows architecture is not supported: $nativeArchitecture" }
}
if (-not $ArtifactPath) {
    $ArtifactPath = Join-Path $root "release\signed\Interview-Coach-$Version-$architecture.appx"
}
if (-not (Test-Path -LiteralPath $ArtifactPath -PathType Leaf)) {
    throw "Signed $architecture installer was not found: $ArtifactPath"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Get-PackageManifest([string]$Path) {
    $archive = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Path).Path)
    try {
        $manifestEntry = $archive.GetEntry("AppxManifest.xml")
        if (-not $manifestEntry) { throw "$Path has no AppxManifest.xml." }
        $reader = [System.IO.StreamReader]::new($manifestEntry.Open())
        try {
            [xml]$reader.ReadToEnd()
        }
        finally {
            $reader.Dispose()
        }
    }
    finally {
        $archive.Dispose()
    }
}

$manifest = Get-PackageManifest $ArtifactPath
$packageIdentity = $manifest.Package.Identity
$manifestChecks = @{
    Name = $packageIdentity.Name
    Publisher = $packageIdentity.Publisher
    Version = $packageIdentity.Version
    ProcessorArchitecture = $packageIdentity.ProcessorArchitecture
}
$expectedManifest = @{
    Name = $expectedIdentity
    Publisher = $expectedPublisher
    Version = $expectedVersion
    ProcessorArchitecture = $architecture
}
foreach ($field in $expectedManifest.Keys) {
    if ($manifestChecks[$field] -cne $expectedManifest[$field]) {
        throw "Manifest $field '$($manifestChecks[$field])' does not match '$($expectedManifest[$field])'."
    }
}

function Confirm-PackageSignature([string]$Path, [string]$Architecture, [int]$WindowsBuild) {
    $toolArchitectures = if ($Architecture -eq "arm64") {
        # Windows 10 on ARM supports x86 emulation but not x64 emulation.
        if ($WindowsBuild -ge 22000) { @("arm64", "x64", "x86") } else { @("arm64", "x86") }
    } else {
        @("x64", "x86")
    }
    $sdkBins = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:ProgramW6432) |
        Where-Object { $_ } | Select-Object -Unique |
        ForEach-Object { Join-Path $_ "Windows Kits\10\bin" }
    $PSNativeCommandUseErrorActionPreference = $false
    foreach ($toolArchitecture in $toolArchitectures) {
        $tools = foreach ($bin in $sdkBins) {
            Get-ChildItem -Path (Join-Path $bin "*\$toolArchitecture\SignTool.exe") `
                -File -ErrorAction SilentlyContinue |
                Where-Object { $_.Directory.Parent.Name -match '^\d+\.\d+\.\d+\.\d+$' }
        }
        foreach ($tool in ($tools | Sort-Object { [version]$_.Directory.Parent.Name } -Descending)) {
            try {
                & $tool.FullName verify /pa /v $Path
            }
            catch [System.Management.Automation.ApplicationFailedException] {
                continue
            }
            if ($LASTEXITCODE -ne 0) {
                throw "Refusing to install because SignTool could not verify the package signature."
            }
            return
        }
    }
    throw "No compatible SignTool.exe could start (tried $($toolArchitectures -join ', ')). Install the Windows SDK with $Architecture tools."
}

Confirm-PackageSignature $ArtifactPath $architecture ([Environment]::OSVersion.Version.Build)

$runtimeName = "Microsoft.VCLibs.140.00.UWPDesktop"
$runtimePublisher = "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US"
$ns = [System.Xml.XmlNamespaceManager]::new($manifest.NameTable)
$ns.AddNamespace("appx", "http://schemas.microsoft.com/appx/manifest/foundation/windows10")
$runtime = $manifest.SelectSingleNode("/appx:Package/appx:Dependencies/appx:PackageDependency[@Name='$runtimeName']", $ns)
if (-not $runtime -or $runtime.Publisher -cne $runtimePublisher -or $runtime.MinVersion -notmatch '^\d+\.\d+\.\d+\.\d+$') {
    throw "The package does not declare the Microsoft Visual C++ desktop framework dependency."
}
$runtimeMinVersion = [version]$runtime.MinVersion
$installParameters = @{ Path = $ArtifactPath }
if ($DependencyPath) {
    if (-not (Test-Path -LiteralPath $DependencyPath -PathType Leaf)) {
        throw "The framework package was not found: $DependencyPath"
    }
    $dependency = Get-PackageManifest $DependencyPath
    $frameworkIdentity = $dependency.Package.Identity
    if ($dependency.Package.Properties.Framework -cne "true" `
        -or $frameworkIdentity.Name -cne $runtimeName `
        -or $frameworkIdentity.Publisher -cne $runtimePublisher `
        -or $frameworkIdentity.ProcessorArchitecture -cne $architecture `
        -or [version]$frameworkIdentity.Version -lt $runtimeMinVersion) {
        throw "Pass a Microsoft $runtimeName framework AppX for $architecture, version $runtimeMinVersion or later."
    }
    $installParameters.DependencyPath = @((Resolve-Path -LiteralPath $DependencyPath).Path)
}
else {
    $framework = Get-AppxPackage -Name $runtimeName -PackageTypeFilter Framework -ErrorAction Stop |
        Where-Object {
            $_.Name -ceq $runtimeName -and $_.Publisher -ceq $runtimePublisher `
                -and $_.Architecture.ToString() -eq $architecture -and [version]$_.Version -ge $runtimeMinVersion
        } | Select-Object -First 1
    if (-not $framework) {
        throw "Microsoft $runtimeName version $runtimeMinVersion or later is required for $architecture. Pass the Microsoft framework AppX with -DependencyPath."
    }
}

try {
    Add-AppxPackage @installParameters -ErrorAction Stop
}
catch {
    throw "The verified package could not be installed. If Windows requests user or administrator approval, stop and complete that approval manually. $($_.Exception.Message)"
}

$installed = Get-AppxPackage -Name $expectedIdentity -ErrorAction SilentlyContinue |
    Sort-Object Version -Descending | Select-Object -First 1
if (-not $installed `
    -or $installed.Name -ne $expectedIdentity `
    -or $installed.Publisher -ne $expectedPublisher `
    -or $installed.Version.ToString() -ne $expectedVersion `
    -or $installed.Architecture.ToString() -ne $nativeArchitecture) {
    throw "The installed package identity does not match $expectedIdentity, $expectedPublisher, $expectedVersion, and $nativeArchitecture."
}
Write-Host "Installed Interview Coach $($installed.Version) for $($installed.Architecture)." -ForegroundColor Green
