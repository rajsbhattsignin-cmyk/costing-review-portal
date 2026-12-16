param(
    [string]$Message = ""
)

$ErrorActionPreference = "Stop"

# Move to the folder where this script lives
Set-Location -Path $PSScriptRoot

# Stage all changes (index.html, review-data.js, etc.)
git add -A

# Check if there are actually changes to commit
$status = git status --porcelain
if (-not $status) {
    Write-Host "No changes to publish." -ForegroundColor Yellow
    exit 0
}

if ([string]::IsNullOrWhiteSpace($Message)) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $Message = "Update portal files ($stamp)"
}

git commit -m $Message
git push origin main

Write-Host "Published to main! GitHub Pages will update shortly." -ForegroundColor Green