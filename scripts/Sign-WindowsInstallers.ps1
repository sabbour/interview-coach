<#
.SYNOPSIS
    Signs and verifies built AppX packages with Azure Trusted Signing, then optionally
    uploads them to an existing GitHub release.

.EXAMPLE
    pwsh -NoProfile -File .\scripts\Sign-WindowsInstallers.ps1 -Architecture all -ConfirmSigning
#>

#Requires -Version 7.0

param(
    [ValidateSet("arm64", "x64", "all")]
    [string]$Architecture = "all",
    [string]$Version = "",
    [string]$Repository = "sabbour/interview-coach",
    [string]$AzureEndpoint = "https://eus.codesigning.azure.net/",
    [string]$AzureCodeSigningAccountName = "asabbour-codesigning",
    [string]$AzureCertificateProfileName = "followcursor-cert",
    [string]$ResourceGroupName = "rg-codesigning",
    [string]$AzureCertificateProfileResourceId = "",
    [string]$DlibPath = "",
    [switch]$ConfirmSigning,
    [switch]$Upload
)

$ErrorActionPreference = "Stop"
if (-not $ConfirmSigning) {
    throw "Review the unsigned packages, then pass -ConfirmSigning to authorize Azure Trusted Signing."
}

$root = Split-Path -Parent $PSScriptRoot
if (-not $Version) {
    $Version = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must be MAJOR.MINOR.PATCH." }
$packageVersion = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
if ($Version -ne $packageVersion) {
    throw "Requested version $Version does not match package.json version $packageVersion."
}
$expectedPublisher = "CN=Ahmed Sabbour, O=Ahmed Sabbour, L=Redmond, S=Washington, C=US"
$targets = if ($Architecture -eq "all") { @("arm64", "x64") } else { @($Architecture) }
$releaseDirectory = Join-Path $root "release"
$signedDirectory = Join-Path $releaseDirectory "signed"

function Find-WindowsSdkTool([string]$Name) {
    $tool = @(
        "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\$Name"
        "${env:ProgramFiles}\Windows Kits\10\bin\*\x64\$Name"
    ) | ForEach-Object { Resolve-Path $_ -ErrorAction SilentlyContinue } |
        Sort-Object -Descending | Select-Object -First 1
    if (-not $tool) { throw "The x64 $Name was not found. Install the Windows SDK with x64 tools." }
    $tool.Path
}

function Invoke-Checked([scriptblock]$Command, [string]$Failure) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw $Failure }
}

function Get-ArmResource([string]$Uri, [string]$Failure) {
    $response = az rest --method get --uri $Uri --only-show-errors -o json
    if ($LASTEXITCODE -ne 0 -or -not $response) { throw $Failure }
    $response | ConvertFrom-Json
}

function Test-SignerPermission([string]$ProfileId) {
    $signAction = "Microsoft.CodeSigning/codeSigningAccounts/certificateProfiles/Sign/action"
    $uri = "$ProfileId/providers/Microsoft.Authorization/permissions?api-version=2022-04-01"
    do {
        $permissions = Get-ArmResource $uri "Could not read effective permissions on the Trusted Signing certificate profile."
        foreach ($permission in $permissions.value) {
            if (
                (($permission.actions | Where-Object { $signAction -like $_ }) -and
                    -not ($permission.notActions | Where-Object { $signAction -like $_ })) -or
                (($permission.dataActions | Where-Object { $signAction -like $_ }) -and
                    -not ($permission.notDataActions | Where-Object { $signAction -like $_ }))
            ) {
                return $true
            }
        }
        $uri = $permissions.nextLink
    } while ($uri)
    return $false
}

$inputArtifacts = @{}
$signedArtifacts = @{}
foreach ($target in $targets) {
    $name = "Interview-Coach-$Version-$target.appx"
    $inputArtifacts[$target] = Join-Path $releaseDirectory $name
    $signedArtifacts[$target] = Join-Path $signedDirectory $name
    if (-not (Test-Path $inputArtifacts[$target] -PathType Leaf)) {
        throw "Unsigned AppX was not found: $($inputArtifacts[$target])"
    }
}

# Validate every selected input before any copy is signed.
foreach ($target in $targets) {
    Invoke-Checked {
        & node (Join-Path $root "scripts\validate-windows-installer.mjs") `
            --arch $target --artifact $inputArtifacts[$target]
    } "Unsigned $target AppX validation failed."
}

if (-not $AzureCertificateProfileResourceId) {
    $subscriptionId = az account show --query id -o tsv --only-show-errors
    if ($LASTEXITCODE -ne 0 -or -not $subscriptionId) {
        throw "No active Azure CLI subscription. Run 'az login' or pass -AzureCertificateProfileResourceId."
    }
    $AzureCertificateProfileResourceId = "/subscriptions/$subscriptionId/resourceGroups/$ResourceGroupName/providers/" +
        "Microsoft.CodeSigning/codeSigningAccounts/$AzureCodeSigningAccountName/certificateProfiles/$AzureCertificateProfileName"
}
$profileIdPattern = '^/subscriptions/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/resourceGroups/[^/\\?#\s]+/providers/Microsoft\.CodeSigning/codeSigningAccounts/(?<account>[\w-]+)/certificateProfiles/(?<profile>[\w-]+)$'
if ($AzureCertificateProfileResourceId -notmatch $profileIdPattern) {
    throw "Pass a full Trusted Signing certificate profile resource ID."
}
$AzureCodeSigningAccountName = $Matches.account
$AzureCertificateProfileName = $Matches.profile
$profile = Get-ArmResource "${AzureCertificateProfileResourceId}?api-version=2024-02-05-preview" `
    "Trusted Signing certificate profile lookup failed. Check the resource ID and Azure CLI sign-in."
if ($profile.id -ne $AzureCertificateProfileResourceId) {
    throw "The returned Trusted Signing certificate profile ID does not match the requested ID."
}
$certificate = $profile.properties.certificates | Select-Object -First 1
$publisher = $certificate.subjectName
if (-not $publisher) { throw "The Trusted Signing profile has no active certificate subject." }
if ($publisher -cne $expectedPublisher) {
    throw "Trusted Signing publisher '$publisher' does not match '$expectedPublisher'."
}
if (-not (Test-SignerPermission $AzureCertificateProfileResourceId)) {
    throw "The Azure CLI identity cannot sign with this certificate profile. Assign the Artifact Signing Certificate Profile Signer role on the profile."
}

if (-not $DlibPath) {
    $dlib = Get-ChildItem "$HOME\.nuget\packages\microsoft.trusted.signing.client" `
        -Filter Azure.CodeSigning.Dlib.dll -Recurse -ErrorAction SilentlyContinue |
        Where-Object FullName -Match '[\\/]x64[\\/]' |
        Sort-Object FullName -Descending | Select-Object -First 1
    if (-not $dlib) { throw "Azure.CodeSigning.Dlib.dll was not found. Pass -DlibPath." }
    $DlibPath = $dlib.FullName
}
if (-not (Test-Path $DlibPath -PathType Leaf)) { throw "The Trusted Signing Dlib was not found: $DlibPath" }

New-Item -ItemType Directory -Path $signedDirectory -Force | Out-Null
$metadata = Join-Path $signedDirectory "trusted-signing-metadata.json"
@{
    Endpoint = $AzureEndpoint
    CodeSigningAccountName = $AzureCodeSigningAccountName
    CertificateProfileName = $AzureCertificateProfileName
} | ConvertTo-Json | Set-Content $metadata -Encoding utf8NoBOM

$signTool = Find-WindowsSdkTool "SignTool.exe"
foreach ($target in $targets) {
    Copy-Item $inputArtifacts[$target] $signedArtifacts[$target] -Force
}

foreach ($target in $targets) {
    $artifact = $signedArtifacts[$target]
    Invoke-Checked {
        & $signTool sign /v /fd SHA256 /tr "http://timestamp.acs.microsoft.com" /td SHA256 `
            /dlib $DlibPath /dmdf $metadata $artifact
    } "Azure Trusted Signing failed for $artifact."
    Invoke-Checked { & $signTool verify /pa /v $artifact } "SignTool verification failed for $artifact."
    Write-Host "Signed and verified: $artifact" -ForegroundColor Green
}

foreach ($target in $targets) {
    Invoke-Checked {
        & node (Join-Path $root "scripts\validate-windows-installer.mjs") `
            --arch $target --artifact $signedArtifacts[$target] --require-signed
    } "Signed $target AppX validation failed."
}

if ($Upload) {
    Invoke-Checked { gh release view "v$Version" --repo $Repository } "GitHub release v$Version does not exist."
    foreach ($target in $targets) {
        $artifact = $signedArtifacts[$target]
        Invoke-Checked { gh release upload "v$Version" $artifact --repo $Repository --clobber } "Upload failed for $artifact."
    }
}

Remove-Item $metadata -Force
