param(
    [ValidateSet('install', 'uninstall', 'verify')]
    [string]$Action = 'install',
    [string]$CanvasRoot = ''
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$patchScript = Join-Path $projectRoot 'patch.py'

if (-not $CanvasRoot) {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = 'Select the Infinite Canvas folder (the folder containing main.py)'
    $dialog.ShowNewFolderButton = $false
    if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
        throw 'No Infinite Canvas folder was selected.'
    }
    $CanvasRoot = $dialog.SelectedPath
}

$CanvasRoot = [System.IO.Path]::GetFullPath($CanvasRoot)
$bundledPython = Join-Path $CanvasRoot 'python\python.exe'
if (Test-Path -LiteralPath $bundledPython) {
    & $bundledPython $patchScript $Action $CanvasRoot
} elseif (Get-Command py.exe -ErrorAction SilentlyContinue) {
    & py.exe -3 $patchScript $Action $CanvasRoot
} elseif (Get-Command python.exe -ErrorAction SilentlyContinue) {
    & python.exe $patchScript $Action $CanvasRoot
} else {
    throw 'Python was not found. Select an Infinite Canvas folder that includes python\python.exe.'
}

if ($LASTEXITCODE -ne 0) {
    throw "Patch command failed with exit code $LASTEXITCODE."
}
