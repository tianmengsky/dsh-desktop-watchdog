# Pin the kernel process object across image, birth-time and termination checks.
param([int]$TargetId, [string]$ExpectedImage, [string]$Birth, [string]$ScriptPath,
      [string]$StateFile, [string]$Generation, [long]$Heartbeat, [switch]$Terminate)
$ErrorActionPreference = 'Stop'
function Invoke-VerifiedAction($target, $ExpectedImage, $Birth, $ScriptPath, $StateFile, $Generation, $Heartbeat, $Terminate) {
    try { $null = $target.Handle }
    catch { if ($target.HasExited) { return 'null' }; throw }
    if ($target.HasExited) { return 'null' }
    $start = $target.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
    $image = $target.MainModule.FileName
    if (!$image) { throw 'Process image unavailable' }
    $matchesIdentity = $image -ieq $ExpectedImage -and (!$Birth -or $Birth -ceq $start)
    if ($matchesIdentity -and $ScriptPath) {
        $row = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $target.Id)
        $pattern = '(?:^|\s)"?' + [Regex]::Escape($ScriptPath) + '"?(?:\s|$)'
        $matchesIdentity = $row -and $row.CommandLine -imatch $pattern
    }
    if ($Terminate -and $StateFile) {
        $binding = [IO.File]::ReadAllText($StateFile) | ConvertFrom-Json
        if ($ScriptPath) {
            if ($binding.heartbeatAt -ne $Heartbeat -or $binding.pid -ne $target.Id -or $binding.birth -cne $Birth) {
                throw 'Guardian lease changed'
            }
        } elseif ($binding.generation -cne $Generation -or !$binding.enabled) { throw 'Desktop ownership changed' }
    }
    if ($Terminate -and $matchesIdentity -and $Birth -and !$target.HasExited) { $target.Kill() }
    @{ birth = $start; matches = [bool]$matchesIdentity } | ConvertTo-Json -Compress
}
if ($MyInvocation.InvocationName -ne '.') {
    try { $target = [Diagnostics.Process]::GetProcessById($TargetId) }
    catch [ArgumentException] { 'null'; exit 0 }
    try { Invoke-VerifiedAction $target $ExpectedImage $Birth $ScriptPath $StateFile $Generation $Heartbeat $Terminate }
    finally { $target.Dispose() }
}
