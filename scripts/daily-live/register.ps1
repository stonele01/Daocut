[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$Config,
    [Parameter(Mandatory)][ValidatePattern('^([01]\d|2[0-3]):[0-5]\d$')][string]$At,
    [string]$TaskName = 'Daocut-DailyLive'
)
$ErrorActionPreference = 'Stop'
$configPath = (Resolve-Path -LiteralPath $Config).Path
$runner = Join-Path $PSScriptRoot 'run.mjs'
$nodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
& $nodePath $runner --config $configPath --check-config
if ($LASTEXITCODE -ne 0) { throw 'Invalid daily replay configuration' }
if ((Get-TimeZone).Id -ne 'China Standard Time') { throw 'Set the task host to China Standard Time before registering' }
$account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
if ($PSCmdlet.ShouldProcess("$TaskName ($account, daily $At)", 'Register Daocut task')) {
    $action = New-ScheduledTaskAction -Execute $nodePath -Argument ('"{0}" --config "{1}"' -f $runner, $configPath) -WorkingDirectory $PSScriptRoot
    $trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::ParseExact($At, 'HH:mm', [cultureinfo]::InvariantCulture))
    $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances Parallel -ExecutionTimeLimit ([timespan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings
}
