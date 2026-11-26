<#
.SYNOPSIS
    Builds unsigned Interview Coach AppX packages for ARM64, AMD64, or both.

.EXAMPLE
    pwsh -NoProfile -File .\scripts\Build-WindowsInstallers.ps1 -Architecture all
#>

#Requires -Version 7.0

param(
    [ValidateSet("arm64", "x64", "all")]
    [string]$Architecture = "all"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$targets = if ($Architecture -eq "all") { @("arm64", "x64") } else { @($Architecture) }

Push-Location $root
try {
    foreach ($target in $targets) {
        npm.cmd run "desktop:dist:$target"
        if ($LASTEXITCODE -ne 0) { throw "The $target package build failed." }
        & node ".\scripts\validate-windows-installer.mjs" --arch $target
        if ($LASTEXITCODE -ne 0) { throw "The $target package validation failed." }
    }
}
finally {
    Pop-Location
}
