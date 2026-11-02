[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-zA-Z0-9_.-]{3,64}$')]
    [string]$Username,

    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$DisplayName,

    [Parameter(Mandatory = $true)]
    [ValidateSet('admin', 'atencion', 'cocina')]
    [string]$Role
)

$ErrorActionPreference = 'Stop'
$taskProject = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskPnpm = (Get-Command pnpm.cmd -CommandType Application -ErrorAction Stop).Source
$taskVariables = @('COPILOTO_USERNAME', 'COPILOTO_DISPLAY_NAME', 'COPILOTO_ROLE', 'COPILOTO_PASSWORD')
$taskEnvironmentBefore = @{}
foreach ($taskVariable in $taskVariables) {
    $taskEnvironmentBefore[$taskVariable] = [Environment]::GetEnvironmentVariable($taskVariable, 'Process')
}

$taskSecurePassword = $null
$taskPasswordPointer = [IntPtr]::Zero
$taskPlainPassword = $null
$taskExitCode = 1
try {
    $taskSecurePassword = Read-Host ('Contrasena de ' + $Username + ' (12 a 128 caracteres)') -AsSecureString
    $taskPasswordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($taskSecurePassword)
    $taskPlainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($taskPasswordPointer)
    if ($taskPlainPassword.Length -lt 12 -or $taskPlainPassword.Length -gt 128) {
        throw 'La contrasena debe tener entre 12 y 128 caracteres.'
    }

    [Environment]::SetEnvironmentVariable('COPILOTO_USERNAME', $Username, 'Process')
    [Environment]::SetEnvironmentVariable('COPILOTO_DISPLAY_NAME', $DisplayName, 'Process')
    [Environment]::SetEnvironmentVariable('COPILOTO_ROLE', $Role, 'Process')
    [Environment]::SetEnvironmentVariable('COPILOTO_PASSWORD', $taskPlainPassword, 'Process')

    Push-Location -LiteralPath $taskProject
    try {
        # Credentials travel only through the child environment. The command
        # line contains no password, URL, token or user-supplied shell fragment.
        # Windows PowerShell 5 treats native progress on stderr as an error
        # record. Judge the CLI by its exit code, preserving its normal output.
        $taskNativePreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            & $taskPnpm user:create
            $taskExitCode = $LASTEXITCODE
            if ($null -eq $taskExitCode) { $taskExitCode = 1 }
        } finally {
            $ErrorActionPreference = $taskNativePreference
        }
    } finally {
        Pop-Location
    }
} catch {
    Write-Verbose ('Tipo de incidencia: ' + $_.Exception.GetType().Name + '; identificador: ' + $_.FullyQualifiedErrorId)
    [Console]::Error.WriteLine('No se pudo crear el usuario. Revisa los datos, la conexion y las migraciones; la contrasena debe tener entre 12 y 128 caracteres.')
    $taskExitCode = 1
} finally {
    foreach ($taskVariable in $taskVariables) {
        [Environment]::SetEnvironmentVariable($taskVariable, $taskEnvironmentBefore[$taskVariable], 'Process')
    }
    if ($taskPasswordPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($taskPasswordPointer)
    }
    if ($null -ne $taskSecurePassword) { $taskSecurePassword.Dispose() }
    $taskPlainPassword = $null
}
exit $taskExitCode
