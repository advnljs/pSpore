[CmdletBinding(DefaultParameterSetName = 'Window')]
param(
  [Parameter(Mandatory = $true)][string] $ExpectedNodeSha256,
  [switch] $Rollback,
  [Parameter(Mandatory = $true, ParameterSetName = 'Target')][string] $Target,
  [Parameter(ParameterSetName = 'Target')][switch] $GuiProtocol,
  [Parameter(ParameterSetName = 'Target')][switch] $CloseRunning,
  [Parameter(ParameterSetName = 'Target')][string] $ForceLegacyDesktop
)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8

$zh = [Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName -eq 'zh'
function Text-ForWindow([string] $Chinese, [string] $English) {
  if ($zh) { return $Chinese }
  return $English
}

function Get-RuntimeHashWithProgress([string] $Path) {
  $inputFile = [IO.File]::OpenRead($Path)
  $hash = [Security.Cryptography.SHA256]::Create()
  try {
    $buffer = [byte[]]::new(1MB)
    $completed = [long]0
    $total = $inputFile.Length
    $sinceLastUpdate = [Diagnostics.Stopwatch]::StartNew()
    do {
      $frame = @{ type = 'progress'; phase = 'check'; unit = 'bytes'; completed = $completed; total = $total; path = 'resources/node/node.exe' }
      if ($completed -eq 0 -or $completed -eq $total -or $sinceLastUpdate.ElapsedMilliseconds -ge 100) {
        [Console]::Out.WriteLine(($frame | ConvertTo-Json -Compress))
        $sinceLastUpdate.Restart()
      }
      $size = $inputFile.Read($buffer, 0, $buffer.Length)
      if ($size -gt 0) {
        $null = $hash.TransformBlock($buffer, 0, $size, $buffer, 0)
        $completed += $size
      }
    } while ($size -gt 0)
    $null = $hash.TransformFinalBlock($buffer, 0, 0)
    return [BitConverter]::ToString($hash.Hash).Replace('-', '').ToLowerInvariant()
  } finally {
    $hash.Dispose()
    $inputFile.Dispose()
  }
}

$incompatible = Text-ForWindow '请选择兼容的 pSpore 安装，或下载完整的 Windows ZIP。' 'Choose a compatible pSpore installation or download the full Windows ZIP.'
if ($PSCmdlet.ParameterSetName -eq 'Target') {
  try {
    $installation = (Get-Item -LiteralPath $Target).FullName
    $runtime = Join-Path $installation 'resources\node\node.exe'
    if ($ExpectedNodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or !(Test-Path -LiteralPath $runtime -PathType Leaf)) { throw $incompatible }
    $hash = if ($GuiProtocol) { Get-RuntimeHashWithProgress $runtime } else { (Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash }
    if ($hash -ine $ExpectedNodeSha256) { throw $incompatible }
    Remove-Item Env:NODE_OPTIONS, Env:NODE_PATH -ErrorAction SilentlyContinue
    $arguments = @(Join-Path $PSScriptRoot 'apply-overlay.mjs')
    if ($GuiProtocol) { $arguments += '--gui' }
    if ($CloseRunning) { $arguments += '--close-running' }
    if ($ForceLegacyDesktop) {
      if (!$GuiProtocol -or !$CloseRunning -or
          $ForceLegacyDesktop -cnotmatch '^[1-9][0-9]{0,9}:[1-9][0-9]{0,19}(?:,[1-9][0-9]{0,9}:[1-9][0-9]{0,19}){0,23}$') {
        throw 'A forced desktop close requires a confirmed graphical upgrade with process identities.'
      }
      $arguments += "--force-legacy-desktop=$ForceLegacyDesktop"
    }
    if ($Rollback) { $arguments += '--rollback' }
    $arguments += $installation
    & $runtime @arguments
    exit $LASTEXITCODE
  } catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
  }
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$title = Text-ForWindow 'pSpore 覆盖升级' 'pSpore Overlay Upgrade'
try {
  $manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'overlay-manifest.json') | ConvertFrom-Json
  if (!$manifest -or $manifest.platform -ne 'win32' -or $manifest.arch -ne 'x64' -or
    $manifest.appVersion -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][\w.+-]+)?$' -or
    $ExpectedNodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or
    $manifest.runtimeSha256.'resources/node/node.exe' -cne $ExpectedNodeSha256) { throw $incompatible }
  . (Join-Path $PSScriptRoot 'overlay-discovery.ps1')
} catch {
  $null = [Windows.Forms.MessageBox]::Show($_.Exception.Message, $title, 'OK', 'Error')
  exit 1
}

$workerScript = $PSCommandPath

$form = [Windows.Forms.Form]::new()
$form.Text = $title
$form.Name = 'pSporeOverlayUpgrade'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MinimizeBox = $false
$form.MaximizeBox = $false
$form.AutoScaleMode = 'Dpi'
$form.ClientSize = [Drawing.Size]::new(744, 369)

function Add-Control($Control, [string] $Name, [int] $X, [int] $Y, [int] $Width, [int] $Height) {
  $Control.Name = $Name
  $Control.SetBounds($X, $Y, $Width, $Height)
  $form.Controls.Add($Control)
  return $Control
}

$source = Add-Control ([Windows.Forms.Label]::new()) 'SourceVersion' 20 18 345 23
$source.Text = (Text-ForWindow '升级包版本  {0}' 'Overlay package  {0}') -f $manifest.appVersion
$installed = Add-Control ([Windows.Forms.Label]::new()) 'InstalledVersion' 382 18 340 23
$location = Add-Control ([Windows.Forms.Label]::new()) 'InstallLabel' 20 52 700 20
$location.Text = Text-ForWindow '现有安装目录' 'Existing installation'
$selection = Add-Control ([Windows.Forms.ComboBox]::new()) 'Installations' 20 75 594 32
$selection.DropDownStyle = 'DropDownList'
$selection.DropDownWidth = 700
$selection.AccessibleName = $location.Text
$browse = Add-Control ([Windows.Forms.Button]::new()) 'Browse' 624 74 100 28
$browse.Text = Text-ForWindow '浏览…' 'Browse…'
$status = Add-Control ([Windows.Forms.Label]::new()) 'UpgradeStatus' 20 126 704 38
$bar = Add-Control ([Windows.Forms.ProgressBar]::new()) 'UpgradeProgress' 20 171 704 18
$currentFile = Add-Control ([Windows.Forms.TextBox]::new()) 'CurrentFile' 20 199 704 24
$currentFile.ReadOnly = $true
$currentFile.TabStop = $false
$currentFile.AccessibleName = Text-ForWindow '当前文件' 'Current file'
$currentFile.Visible = $false
$details = Add-Control ([Windows.Forms.TextBox]::new()) 'UpgradeDetails' 20 232 704 55
$details.Multiline = $true
$details.ReadOnly = $true
$details.ScrollBars = 'Vertical'
$details.AccessibleName = Text-ForWindow '升级详情' 'Upgrade details'
$details.Visible = $false
$forceWarning = Add-Control ([Windows.Forms.Label]::new()) 'ForceCloseWarning' 20 290 704 28
$forceWarning.ForeColor = [Drawing.Color]::DarkRed
$forceWarning.Text = Text-ForWindow '请先保存旧窗口中的草稿。此操作只会强制关闭所选旧版窗口。' 'Save drafts in the old window first. This only forces the selected older desktop to close.'
$action = Add-Control ([Windows.Forms.Button]::new()) 'ApplyUpgrade' 424 325 196 31
$close = Add-Control ([Windows.Forms.Button]::new()) 'CloseUpgrade' 628 325 96 31
$force = Add-Control ([Windows.Forms.Button]::new()) 'ForceLegacyDesktop' 20 325 360 31
$force.Text = Text-ForWindow '强制关闭旧版并继续' 'Force the older desktop closed and continue'
$force.ForeColor = [Drawing.Color]::DarkRed
$force.AccessibleDescription = $forceWarning.Text
$form.AcceptButton = $action
$form.CancelButton = $close
$installations = [Collections.Generic.List[object]]::new()
$state = @{
  Process = $null; Stdout = $null; Stderr = $null; Errors = ''; Running = @()
  NeedsClose = $false; CloseRequested = $false; ManualRetry = $false; ForceTargets = ''; ForceRequested = $false
  Succeeded = $false; Outcome = ''; ExitCode = 0
}
$runtimePreflight = Text-ForWindow '正在校验所选安装的 Node 运行时…' 'Verifying the embedded Node runtime…'
$verificationQuietSeconds = 30
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 50
$phaseText = @{
  check = Text-ForWindow '正在检查安装…' 'Checking the installation…'
  close = Text-ForWindow '正在关闭所选安装…' 'Closing the selected installation…'
  verify = Text-ForWindow '正在校验文件…' 'Verifying files…'
  apply = Text-ForWindow '正在应用升级…' 'Applying the upgrade…'
  rollback = Text-ForWindow '正在还原文件…' 'Restoring files…'
  complete = Text-ForWindow '程序文件处理完成。' 'Application files are ready.'
}

function Update-Controls {
  $busy = $null -ne $state.Process
  $selection.Enabled = !$busy
  $browse.Enabled = !$busy
  $close.Enabled = !$busy
  $action.Enabled = !$busy -and !$state.Succeeded -and $selection.SelectedIndex -ge 0
  $forceWarning.Visible = !$busy -and $state.ForceTargets.Length -gt 0
  $force.Visible = $forceWarning.Visible
  $force.Enabled = $force.Visible
  $operation = if ($Rollback) { Text-ForWindow '还原上次安装' 'Restore previous install' } else { Text-ForWindow '升级' 'Upgrade' }
  if ($state.NeedsClose) {
    $operation = if ($Rollback) { Text-ForWindow '关闭运行中应用并还原' 'Close running pSpore and restore' }
      else { Text-ForWindow '关闭运行中应用并升级' 'Close running pSpore and upgrade' }
  }
  if ($state.ManualRetry) { $operation = Text-ForWindow '重试' 'Retry' }
  $action.Text = $operation
  $close.Text = if ($state.Succeeded) { Text-ForWindow '关闭' 'Close' } else { Text-ForWindow '取消' 'Cancel' }
}

function Show-Details([string] $Message) {
  $details.Text = $Message
  $details.Visible = $Message.Length -gt 0
}

function Show-SelectedVersion([string] $Version) {
  $installed.Text = (Text-ForWindow '已安装版本  {0}' 'Installed version  {0}') -f $Version
}

function Add-Installation($Item) {
  for ($i = 0; $i -lt $installations.Count; $i++) {
    if ($installations[$i].Path -ieq $Item.Path) { return $i }
  }
  $installations.Add($Item)
  return $selection.Items.Add([string]$Item.Path)
}

function Is-LegacyCloseCandidate($Process) {
  return $Process.kind -eq 'desktop' -and $Process.canForceLegacyDesktop -is [bool] -and $Process.canForceLegacyDesktop
}

function Get-RunningDetails {
  $lines = foreach ($process in ($state.Running | Select-Object -First 24)) {
    $hint = switch ($process.kind) {
      'desktop' {
        if (Is-LegacyCloseCandidate $process) { Text-ForWindow '旧版桌面：先从系统托盘菜单退出 pSpore。' 'Older desktop: First try quitting pSpore from the system tray.' }
        else { Text-ForWindow '桌面应用：从系统托盘菜单退出 pSpore。' 'Desktop: Quit pSpore from the system tray.' }
      }
      'agent' { Text-ForWindow '后台助手：从所选安装目录运行 .\pspore.cmd service stop。' 'Agent: Run .\pspore.cmd service stop from the selected installation.' }
      'terminal' { Text-ForWindow '终端或命令行：关闭此安装的终端客户端，或等命令运行结束。' 'Terminal or CLI: Close the client for this installation or let its command finish.' }
      'other-session' { Text-ForWindow '其他 Windows 会话：请在对应的 Windows 登录会话中退出 pSpore。' 'Other Windows session: Quit pSpore from the Windows session that started it.' }
      default { Text-ForWindow '未识别的进程：确认进程后手动退出。' 'Unidentified process: Identify it and close it manually.' }
    }
    if (!$zh -and $process.detail -and !(Is-LegacyCloseCandidate $process)) { $hint = $process.detail }
    if ($process.pid -match '^[1-9]\d*$') { 'PID {0}  {1}' -f $process.pid, $hint } else { $hint }
  }
  if ($state.Running.Count -gt 24) {
    $lines += (Text-ForWindow '另有 {0} 个进程。' '{0} additional processes.') -f ($state.Running.Count - 24)
  }
  return $lines -join [Environment]::NewLine
}

function Show-Progress($Frame) {
  if ($Frame.type -eq 'running') {
    # Keep the exact instances involved in a force confirmation visible first.
    $state.Running = @($Frame.processes | Where-Object { $null -ne $_ } |
      Sort-Object -Property @{ Expression = { if (Is-LegacyCloseCandidate $_) { 0 } else { 1 } } })
    return
  }
  if ($Frame.type -ne 'progress' -or !$phaseText.ContainsKey([string]$Frame.phase)) { return }
  if ($Frame.phase -eq 'complete') { $state.Outcome = [string]$Frame.outcome }
  $message = $phaseText[[string]$Frame.phase]
  $isRuntimeCheck = $Frame.unit -eq 'bytes'
  if ($isRuntimeCheck) {
    $message = '{0}  {1:N1} / {2:N1} MiB' -f $runtimePreflight, ($Frame.completed / 1MB), ($Frame.total / 1MB)
  }
  if ($Frame.total -gt 0 -and $Frame.total -le [int]::MaxValue -and $null -ne $Frame.completed) {
    if (!$isRuntimeCheck) { $message = '{0}  {1:N0} / {2:N0}' -f $message, $Frame.completed, $Frame.total }
    if ($bar.Style -ne 'Continuous') { $bar.Style = 'Continuous' }
    if ($bar.Maximum -ne $Frame.total) { $bar.Maximum = $Frame.total }
    $bar.Value = [Math]::Max(0, [Math]::Min($bar.Maximum, [int]$Frame.completed))
  } elseif ($bar.Style -ne 'Marquee') {
    $bar.Style = 'Marquee'
  }
  $state.PhaseStatus = $message
  $path = [string]$Frame.path
  # Workers repeat their latest frame while slow I/O is pending.
  $point = if ($Frame.phase -eq 'verify' -or ($Frame.phase -eq 'check' -and $null -ne $Frame.total)) {
    '{0}|{1}|{2}|{3}|{4}' -f $Frame.phase, $Frame.unit, $Frame.completed, $Frame.total, $path
  } else { $null }
  if ($state.VerificationPoint -cne $point) {
    $state.VerificationPoint = $point
    $state.ProgressChangedAt = $state.OperationClock.Elapsed.TotalSeconds
  }
  if ($currentFile.Text -cne $path) {
    $currentFile.Text = $path
    $currentFile.Visible = $path.Length -gt 0
    $currentFile.SelectionStart = $path.Length
    $currentFile.ScrollToCaret()
  }
}

function Read-ProgressLines([string] $Key, $Reader) {
  # Each read completes asynchronously. Limit one UI tick so a large manifest
  # cannot delay redraws or keyboard input while thousands of files are verified.
  for ($lineNo = 0; $lineNo -lt 200 -and $state[$Key] -and $state[$Key].IsCompleted; $lineNo++) {
    $read = $state[$Key]
    $state[$Key] = $null
    try { $line = $read.GetAwaiter().GetResult() }
    catch { $state.Errors += $_.Exception.Message + [Environment]::NewLine; break }
    if ($null -eq $line) { break }
    if ($Key -eq 'Stdout') {
      if ($line.StartsWith('{')) { Show-Progress (ConvertFrom-Json -InputObject $line -ErrorAction SilentlyContinue) }
    } else {
      $state.Errors += $line + [Environment]::NewLine
      if ($state.Errors.Length -gt 12000) { $state.Errors = $state.Errors.Substring($state.Errors.Length - 12000) }
    }
    $state[$Key] = $Reader.ReadLineAsync()
  }
}

function Complete-Operation([int] $Code) {
  $timer.Stop()
  $state.Process.Dispose()
  $state.Process = $null
  $bar.Style = 'Continuous'
  $state.ExitCode = $Code
  $currentFile.Visible = $false
  switch ($Code) {
    0 {
      $state.Succeeded = $true
      $bar.Value = $bar.Maximum
      $status.Text = if ($Rollback) { Text-ForWindow '还原完成。' 'The previous installation has been restored.' }
        else { Text-ForWindow '升级完成。现在可以重新打开 pSpore。' 'Upgrade complete. You can reopen pSpore.' }
      if ($state.Outcome -eq 'already-current') {
        $status.Text = Text-ForWindow '此安装已是当前版本。' 'This installation is already up to date.'
      }
      $selectedIndex = $selection.SelectedIndex
      try {
        $result = Get-PSporeInstallation -Path $installations[$selectedIndex].Path
        if ($result) {
          $installations[$selectedIndex] = $result
          Show-SelectedVersion $result.Version
        }
      } catch { Show-Details $_.Exception.Message }
    }
    3 {
      $state.ExitCode = 0
      $bar.Value = 0
      $canClose = $state.Running.Count -eq 0 -or @($state.Running | Where-Object { $_.kind -in @('desktop', 'agent') -or !$_.kind }).Count -gt 0
      $state.NeedsClose = !$state.CloseRequested -and $canClose
      $state.ManualRetry = !$state.NeedsClose
      $cannotForce = @($state.Running | Where-Object { $_.kind -notin @('desktop', 'agent') }).Count -gt 0
      if ($state.CloseRequested -and !$state.ForceRequested -and !$cannotForce) {
        $legacy = @($state.Running | Where-Object { Is-LegacyCloseCandidate $_ })
        $valid = @($legacy | Where-Object { $_.pid -cmatch '^[1-9][0-9]{0,9}$' -and $_.creationTime -is [string] -and
          $_.creationTime -cmatch '^[1-9][0-9]{0,19}$' })
        if ($legacy.Count -le 24 -and $valid.Count -eq $legacy.Count) {
          $state.ForceTargets = ($valid | ForEach-Object { '{0}:{1}' -f $_.pid, $_.creationTime }) -join ','
        }
      }
      $status.Text = if ($state.ManualRetry) {
        Text-ForWindow '升级仍受占用。请按下方提示退出相关进程，再重试。' 'The update is still blocked. Follow the instructions below, then retry.'
      } elseif ($state.Running.Count -gt 0) {
        (Text-ForWindow '所选安装仍有 {0} 个进程在运行。请确认关闭并继续。' 'The selected installation has {0} running processes. Confirm to close them and continue.') -f $state.Running.Count
      } else {
        Text-ForWindow '所选安装仍在运行。请确认关闭并继续。' 'The selected installation is running. Confirm to close it and continue.'
      }
      Show-Details (Get-RunningDetails)
    }
    default {
      $bar.Value = 0
      $status.Text = (Text-ForWindow '操作未完成（退出码 {0}）。' 'The operation did not finish (exit code {0}).') -f $Code
      Show-Details $state.Errors.Trim()
    }
  }
  Update-Controls
  if ($state.ForceTargets) { $action.Select() }
}

function Start-Operation([switch] $ForceLegacy) {
  if ($state.Process -or $selection.SelectedIndex -lt 0) { return }
  if ($ForceLegacy -and !$state.ForceTargets) { return }
  $targetPath = [string]$installations[$selection.SelectedIndex].Path
  $quotedTarget = '"' + ($targetPath -replace '(\\+)$', '$1$1') + '"'
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $info.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $workerScript + '" -GuiProtocol -ExpectedNodeSha256 ' +
    $ExpectedNodeSha256 + ' -Target ' + $quotedTarget
  if ($Rollback) { $info.Arguments += ' -Rollback' }
  $state.ForceRequested = [bool]$ForceLegacy
  $state.CloseRequested = $state.NeedsClose -or $state.ForceRequested
  if ($state.CloseRequested) { $info.Arguments += ' -CloseRunning' }
  if ($state.ForceRequested) { $info.Arguments += ' -ForceLegacyDesktop ' + $state.ForceTargets }
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.StandardOutputEncoding = $utf8
  $info.StandardErrorEncoding = $utf8
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $info
  try {
    if (!$process.Start()) { throw (Text-ForWindow '无法启动升级程序。' 'Could not start the updater.') }
    $state.Process = $process
    $state.Errors = ''
    $state.Running = @()
    $state.Outcome = ''
    $state.Stdout = $process.StandardOutput.ReadLineAsync()
    $state.Stderr = $process.StandardError.ReadLineAsync()
    $state.NeedsClose = $false
    $state.ManualRetry = $false
    $state.ForceTargets = ''
    $state.OperationClock = [Diagnostics.Stopwatch]::StartNew()
    $state.VerificationPoint = 'preflight'
    $state.ProgressChangedAt = 0
    $state.PhaseStatus = $runtimePreflight
    $bar.Style = 'Marquee'
    $status.Text = $runtimePreflight
    $currentFile.Text = 'resources/node/node.exe'
    $currentFile.Visible = $true
    Show-Details ''
    Update-Controls
    $timer.Start()
  } catch {
    if ($state.Process) { $timer.Start() } else { $process.Dispose() }
    $status.Text = Text-ForWindow '无法启动升级程序。' 'Could not start the updater.'
    Show-Details $_.Exception.Message
    $state.ExitCode = 1
    Update-Controls
  }
}

$timer.Add_Tick({
  if (!$state.Process) { return }
  Read-ProgressLines 'Stdout' $state.Process.StandardOutput
  Read-ProgressLines 'Stderr' $state.Process.StandardError
  $elapsed = [int][Math]::Floor($state.OperationClock.Elapsed.TotalSeconds)
  $message = (Text-ForWindow '{0}  已用 {1} 秒' '{0}  {1} s elapsed') -f $state.PhaseStatus, $elapsed
  if ($null -ne $state.VerificationPoint) {
    $quiet = [int][Math]::Floor($state.OperationClock.Elapsed.TotalSeconds - $state.ProgressChangedAt)
    if ($quiet -ge $verificationQuietSeconds) {
      $message += (Text-ForWindow '（校验进度已 {0} 秒未变化）' ' (no verification progress for {0} s)') -f $quiet
    }
  }
  if ($status.Text -cne $message) { $status.Text = $message }
  if ($state.Process.HasExited -and !$state.Stdout -and !$state.Stderr) { Complete-Operation $state.Process.ExitCode }
})
$selection.Add_SelectedIndexChanged({
  $state.NeedsClose = $false
  $state.ManualRetry = $false
  $state.ForceTargets = ''
  $state.Succeeded = $false
  $state.ExitCode = 0
  $bar.Visible = $true
  $bar.Style = 'Continuous'
  $bar.Value = 0
  $currentFile.Visible = $false
  Show-Details ''
  if ($selection.SelectedIndex -ge 0) {
    Show-SelectedVersion $installations[$selection.SelectedIndex].Version
    $status.Text = if ($Rollback) { Text-ForWindow '确认安装目录后，可以还原上次安装。' 'Confirm the folder to restore your previous installation.' }
      else { Text-ForWindow '确认安装目录后，可以开始升级。' 'Confirm the installation folder to begin.' }
  } else { Show-SelectedVersion '—' }
  Update-Controls
})
$browse.Add_Click({
  $picker = [Windows.Forms.FolderBrowserDialog]::new()
  $picker.Description = Text-ForWindow '选择包含 pSpore.exe 的文件夹' 'Choose the folder containing pSpore.exe'
  $picker.ShowNewFolderButton = $false
  if ($selection.SelectedIndex -ge 0) { $picker.SelectedPath = $installations[$selection.SelectedIndex].Path }
  try {
    if ($picker.ShowDialog($form) -ne 'OK') { return }
    $found = Get-PSporeInstallation -Path $picker.SelectedPath
    if (!$found) { throw $incompatible }
    $selection.SelectedIndex = Add-Installation $found
  } catch { Show-Details $_.Exception.Message }
  finally { $picker.Dispose() }
})
$action.Add_Click({ Start-Operation })
$force.Add_Click({ Start-Operation -ForceLegacy })
$close.Add_Click({ $form.Close() })
$form.Add_FormClosing({ param($Sender, $Event) if ($state.Process) { $Event.Cancel = $true } })
$form.Add_Shown({
  $form.Refresh()
  try {
    foreach ($item in @(Find-PSporeInstallations -OverlayDirectory $PSScriptRoot)) {
      if ($item) { $null = Add-Installation $item }
    }
    switch ($installations.Count) {
      0 { $status.Text = Text-ForWindow '未自动找到安装。请浏览并选择原安装目录。' 'No installation was found automatically. Browse to the existing folder.' }
      1 { $selection.SelectedIndex = 0 }
      default { $status.Text = Text-ForWindow '找到多个安装。请选择要操作的安装。' 'More than one installation was found. Choose which one to update.' }
    }
  } catch {
    $status.Text = Text-ForWindow '请浏览并选择原安装目录。' 'Browse to your existing installation.'
    Show-Details $_.Exception.Message
  }
})

Show-SelectedVersion '—'
$status.Text = Text-ForWindow '正在查找已有安装…' 'Looking for existing installations…'
Update-Controls
try { $null = $form.ShowDialog() }
finally {
  $timer.Dispose()
  $form.Dispose()
}
exit $state.ExitCode
