$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not $env:WEBIQ_API_KEY) {
    $secret = Read-Host 'Enter your rotated WebIQ API key (hidden; held in memory only)' -AsSecureString
    $env:WEBIQ_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
    if (-not $env:WEBIQ_API_KEY.Trim()) {
        throw 'A nonempty WebIQ API key is required.'
    }
}
try {
    node --env-file-if-exists=.env launch.mjs
} finally {
    Remove-Item Env:\WEBIQ_API_KEY -ErrorAction SilentlyContinue
}
