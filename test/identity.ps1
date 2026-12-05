# Run the shipping predicate on an in-memory object. No process lookup or signal.
. (Join-Path $PSScriptRoot '../lib/process.ps1')
$image = 'X:\fixture\DeepSeek Harness.exe'
$instant = [datetime]::UtcNow
$token = $instant.ToFileTimeUtc().ToString()
$mock = [pscustomobject]@{ Handle = 42; HasExited = $false; StartTime = $instant; Id = 17
    MainModule = @{ FileName = $image }; Terminations = 0 }
$mock | Add-Member ScriptMethod Kill { $this.Terminations++ }
function Get-CimInstance { return @{ CommandLine = '"X:\fixture\DeepSeek Harness.exe" "X:\guardian.mjs"' } }
$null = Invoke-VerifiedAction $mock $image 'other-birth' '' '' '' 0 $true
$null = Invoke-VerifiedAction $mock 'X:\other.exe' $token '' '' '' 0 $true
$null = Invoke-VerifiedAction $mock $image $token 'X:\other-guardian.mjs' '' '' 0 $true
if ($mock.Terminations -ne 0) { throw 'Wrong process accepted' }
$null = Invoke-VerifiedAction $mock $image $token 'X:\guardian.mjs' '' '' 0 $true
if ($mock.Terminations -ne 1) { throw 'Exact guardian identity rejected' }
'Pinned identity predicate passed'
