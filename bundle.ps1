param(
    [string]$SourceTxt = "codebase_refactored_JMkgic.txt"
)

$ErrorActionPreference = "Stop"
$RootPath = $PSScriptRoot
$InputPath = Join-Path $RootPath $SourceTxt

if (-not (Test-Path $InputPath)) {
    Write-Host "Error: Could not find '$SourceTxt' in $RootPath" -ForegroundColor Red
    exit 1
}

$RawText = [System.IO.File]::ReadAllText($InputPath, [System.Text.Encoding]::UTF8)

# Matches the exact delimiter format in codebase_refactored_JMkgic.txt:
# ================================================================================
# FILE: filename.ext
# ================================================================================
$Pattern = '(?m)^={10,}\r?\nFILE:\s*([^\r\n]+?)\r?\n={10,}\r?\n([\s\S]*?)(?=\r?\n={10,}\r?\nFILE:|\z)'
$Matches = [regex]::Matches($RawText, $Pattern)

if ($Matches.Count -eq 0) {
    Write-Host "No 'FILE:' blocks detected in $SourceTxt!" -ForegroundColor Red
    exit 1
}

# 1. UNCOUPLE & WRITE ALL 15 INDIVIDUAL FILES
$CreatedFiles = @()
foreach ($M in $Matches) {
    $RelPath = ($M.Groups[1].Value.Trim() -replace '^[.\\/]+', '') -replace '/', '\'
    $Code = $M.Groups[2].Value.TrimEnd()

    $FullDest = Join-Path $RootPath $RelPath
    $DestDir = Split-Path $FullDest -Parent
    if (-not (Test-Path $DestDir)) {
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    }

    [System.IO.File]::WriteAllText($FullDest, $Code + "`r`n", [System.Text.UTF8Encoding]::new($false))
    $LineCount = ($Code -split '\r?\n').Count
    $CreatedFiles += [PSCustomObject]@{ Path = $RelPath; Lines = $LineCount; FullPath = $FullDest }
    Write-Host "Unpacked: $RelPath ($LineCount lines)" -ForegroundColor Green
}

# 2. GENERATE COMPACT CODEBASE MAP FOR AI REVIEW
$MapPath = Join-Path $RootPath "codebase_map.txt"
$MapOut = [System.IO.StreamWriter]::new($MapPath, $false, [System.Text.UTF8Encoding]::new($false))

$TotalLines = ($CreatedFiles | Measure-Object -Property Lines -Sum).Sum
$MapOut.WriteLine("================================================================================")
$MapOut.WriteLine("CODEBASE ARCHITECTURE MAP | Files: $($CreatedFiles.Count) | Total Lines: $TotalLines")
$MapOut.WriteLine("================================================================================")
$MapOut.WriteLine("")
$MapOut.WriteLine("--- FILE INVENTORY ---")
foreach ($Item in $CreatedFiles) {
    $MapOut.WriteLine("  - $($Item.Path) ($($Item.Lines) lines)")
}
$MapOut.WriteLine("")
$MapOut.WriteLine("--- MODULE DEPENDENCIES, EXPORTS, FUNCTIONS & DOM HOOKS ---")

foreach ($Item in $CreatedFiles) {
    $MapOut.WriteLine("")
    $MapOut.WriteLine("FILE: $($Item.Path) ($($Item.Lines) lines)")
    $Lines = Get-Content -Path $Item.FullPath -ErrorAction SilentlyContinue
    $Ext = [System.IO.Path]::GetExtension($Item.Path).ToLower()

    if ($Ext -eq ".js") {
        foreach ($Line in $Lines) {
            if ($Line -match '^\s*(import\s+|export\s+|function\s+|async\s+function\s+|const\s+\w+\s*=\s*(async\s*)?\(|document\.getElementById|document\.querySelector|data-action=|apiFetch\()') {
                $MapOut.WriteLine("  $($Line.Trim())")
            }
        }
    }
    elseif ($Ext -eq ".html") {
        foreach ($Line in $Lines) {
            if ($Line -match '(id=|data-action=|<script|<link)') {
                $MapOut.WriteLine("  $($Line.Trim())")
            }
        }
    }
    elseif ($Ext -eq ".ps1") {
        foreach ($Line in $Lines) {
            if ($Line -match '^\s*(param\(|git\s+)') {
                $MapOut.WriteLine("  $($Line.Trim())")
            }
        }
    }
}

$MapOut.Close()
Write-Host "`nDone! Unpacked $($CreatedFiles.Count) files ($TotalLines total lines)." -ForegroundColor Cyan
Write-Host "Generated 'codebase_map.txt' ready to upload to Gemini for review." -ForegroundColor Cyan