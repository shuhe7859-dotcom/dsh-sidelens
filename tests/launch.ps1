param([int]$Port = 38765, [string]$Dsh = $env:DSH_CLI, [switch]$Resume)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
if (!$Dsh) {
    $cmd = Get-Command dsh.cmd -ErrorAction SilentlyContinue
    if ($cmd) { $Dsh = $cmd.Source }
    elseif ($IsWindows) {
        $key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
        $Dsh = Get-ItemProperty -Path "HKCU:\$key","HKLM:\$key" -ErrorAction SilentlyContinue |
            Where-Object { $_.DisplayName -like 'DeepSeek Harness*' -and $_.InstallLocation } |
            ForEach-Object { Join-Path $_.InstallLocation 'resources/runtime/cli/bin/dsh.cmd' } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
            Select-Object -First 1
    }
}
if (!$Dsh -or !(Test-Path -LiteralPath $Dsh -PathType Leaf)) {
    throw '找不到 dsh.cmd。请将其所在目录加入 PATH，或通过 DSH_CLI 或 -Dsh 指定完整路径。'
}
$Dsh = (Resolve-Path -LiteralPath $Dsh).Path
$lab = New-Item -ItemType Directory -Force .lab
$env:npm_config_store_dir = Join-Path $lab.FullName 'store'
$env:npm_config_cache = Join-Path $lab.FullName 'npm-cache'
if ($Resume) {
    $run = Get-Item -LiteralPath (Get-Content (Join-Path $lab.FullName 'latest-run.txt') -Raw).Trim()
    if ($run.Parent.FullName -ne $lab.FullName -or $run.Name -notmatch '^run-[a-f0-9]{32}$' -or $run.LinkType) {
        throw '只能重启 .lab 内的独立测试配置'
    }
    $env:DSH_HOME = $run.FullName
} else {
    $env:DSH_HOME = Join-Path $lab.FullName ('run-' + [guid]::NewGuid().ToString('N'))
    & $Dsh web --help | Out-Null
    if ($LASTEXITCODE) { throw '初始化测试配置失败' }
    $archive = npm pack --silent --pack-destination $env:DSH_HOME
    if ($LASTEXITCODE) { throw '打包失败' }
    & $Dsh plugin --profile web add (Join-Path $env:DSH_HOME $archive)
    if ($LASTEXITCODE) { throw '插件安装失败' }
    $modules = Join-Path $env:DSH_HOME 'profiles/web/node_modules'
    Copy-Item -Recurse tests/provider (Join-Path $modules 'sidelens-test-provider')
}
$env:SIDELENS_TEST_DOCUMENTS = Join-Path $env:DSH_HOME 'Documents'
$env:SIDELENS_TEST_WORKSPACE = (New-Item -ItemType Directory -Force (Join-Path $env:SIDELENS_TEST_DOCUMENTS 'deepseek-harness/default-workspace')).FullName
if (!$Resume) {
    '旁研测试项目使用榆木色。' | Set-Content (Join-Path $env:SIDELENS_TEST_WORKSPACE 'notes.txt') -Encoding utf8NoBOM
}
$patch = (Resolve-Path tests/profile.yml).Path
Set-Location $env:SIDELENS_TEST_WORKSPACE
$env:DSH_HOME | Set-Content (Join-Path $lab.FullName 'latest-run.txt') -Encoding utf8NoBOM
& $Dsh web --patch $patch --no-open --host 127.0.0.1 --port $Port | Tee-Object -FilePath (Join-Path $env:DSH_HOME 'server.log')
exit $LASTEXITCODE
