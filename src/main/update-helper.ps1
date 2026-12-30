param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Extract', 'Apply')]
    [string]$Mode,
    [string]$ZipPath,
    [string]$StagingPath,
    [string]$RequestPath
)

$ErrorActionPreference = 'Stop'

function Write-ApplyResult {
    param(
        [string]$ResultPath,
        [string]$State,
        [string]$Version,
        [string]$Message,
        [switch]$RollbackResult,
        [bool]$RollbackComplete,
        [string]$TransactionId
    )

    $result = [ordered]@{
        state = $State
        version = $Version
    }
    if (-not [string]::IsNullOrEmpty($Message)) {
        $result.message = $Message
    }
    if ($RollbackResult) {
        $result.rollbackComplete = $RollbackComplete
    }
    if (-not [string]::IsNullOrEmpty($TransactionId)) {
        $result.transactionId = $TransactionId
    }

    $json = $result | ConvertTo-Json
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
    $temporaryPath = "$ResultPath.tmp"
    [System.IO.File]::WriteAllText($temporaryPath, $json, $utf8WithoutBom)
    Move-Item -LiteralPath $temporaryPath -Destination $ResultPath -Force
}

function Wait-ForOldProcess {
    param([int]$ProcessId)

    $oldProcess = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($null -ne $oldProcess) {
        $oldProcess.WaitForExit()
    }
}

function Wait-ForNewProcessResult {
    param(
        [System.Diagnostics.Process]$Process,
        [string]$ResultPath,
        [string]$ExpectedVersion,
        [string]$TransactionId
    )

    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    while ($stopwatch.ElapsedMilliseconds -lt 60000) {
        if (Test-Path -LiteralPath $ResultPath -PathType Leaf) {
            try {
                $result = Get-Content -LiteralPath $ResultPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($result.state -eq 'success' -and $result.version -eq $ExpectedVersion `
                    -and $result.transactionId -eq $TransactionId) {
                    return
                }
            }
            catch {
                # result.json may be observed while the new process is still writing it.
            }
        }

        if ($Process.HasExited) {
            throw "The new Parallax process exited before reporting a successful update (exit code $($Process.ExitCode))."
        }

        Start-Sleep -Milliseconds 250
    }

    throw 'Timed out after 60 seconds waiting for the new Parallax process to report success.'
}

function Wait-ForResultConsumption {
    param(
        [System.Diagnostics.Process]$Process,
        [string]$ResultPath
    )

    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    while ($stopwatch.ElapsedMilliseconds -lt 60000) {
        if (-not (Test-Path -LiteralPath $ResultPath)) {
            return
        }
        if ($Process.HasExited) {
            throw 'The restored Parallax process exited before consuming the rollback result.'
        }
        Start-Sleep -Milliseconds 250
    }

    throw 'Timed out after 60 seconds waiting for the restored Parallax process to consume the rollback result.'
}

function Remove-UpdateArtifacts {
    param(
        [string]$WorkRoot,
        [string]$BackupPath,
        [string]$TransactionId,
        [switch]$IncludeBackup
    )

    $lastError = $null
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try {
            if ($IncludeBackup -and (Test-Path -LiteralPath $BackupPath)) {
                $markerPath = Join-Path -Path $BackupPath -ChildPath '.parallax-update-backup'
                if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) {
                    throw 'Refusing to remove a backup directory without the Parallax backup marker.'
                }
                $marker = [System.IO.File]::ReadAllText($markerPath).Trim()
                if ($marker -cne $TransactionId) {
                    throw 'Refusing to remove a backup belonging to another update transaction.'
                }
                Remove-Item -LiteralPath $BackupPath -Recurse -Force -ErrorAction Stop
            }
            if (Test-Path -LiteralPath $WorkRoot) {
                Remove-Item -LiteralPath $WorkRoot -Recurse -Force -ErrorAction Stop
            }
            return
        }
        catch {
            $lastError = $_.Exception.Message
            Start-Sleep -Milliseconds 250
        }
    }

    throw "Failed to clean portable update artifacts: $lastError"
}

function Invoke-UpdateRollback {
    param(
        [string]$AppRoot,
        [string]$BackupPath,
        [bool]$AppRootMoved,
        [bool]$StagingMoved,
        [bool]$DataMoved,
        [System.Diagnostics.Process]$NewProcess
    )

    $rollbackErrors = @()
    $newDataPath = Join-Path -Path $AppRoot -ChildPath 'data'
    $backupDataPath = Join-Path -Path $BackupPath -ChildPath 'data'
    $canRemoveNewRoot = $true

    if ($null -ne $NewProcess) {
        try {
            if (-not $NewProcess.HasExited) {
                Stop-Process -Id $NewProcess.Id -ErrorAction Stop
                $NewProcess.WaitForExit()
            }
            if (-not $NewProcess.HasExited) {
                throw 'The process is still running.'
            }
        }
        catch {
            throw "Cannot roll back because the new process was not confirmed stopped: $($_.Exception.Message)"
        }
    }

    if ($DataMoved) {
        try {
            Move-Item -LiteralPath $newDataPath -Destination $backupDataPath -ErrorAction Stop
        }
        catch {
            # Do not delete the new root if it still contains the user's data.
            $rollbackErrors += "Failed to restore data to the backup: $($_.Exception.Message)"
            $canRemoveNewRoot = $false
        }
    }

    if ($StagingMoved -and $canRemoveNewRoot -and (Test-Path -LiteralPath $AppRoot)) {
        try {
            Remove-Item -LiteralPath $AppRoot -Recurse -Force -ErrorAction Stop
        }
        catch {
            $rollbackErrors += "Failed to remove the unsuccessful installation: $($_.Exception.Message)"
        }
    }

    if ($AppRootMoved -and (Test-Path -LiteralPath $BackupPath)) {
        if (Test-Path -LiteralPath $AppRoot) {
            $rollbackErrors += 'Failed to restore the backup because the application root still exists.'
        }
        else {
            try {
                Move-Item -LiteralPath $BackupPath -Destination $AppRoot -ErrorAction Stop
                $restoredMarkerPath = Join-Path -Path $AppRoot -ChildPath '.parallax-update-backup'
                if (Test-Path -LiteralPath $restoredMarkerPath -PathType Leaf) {
                    Remove-Item -LiteralPath $restoredMarkerPath -Force -ErrorAction Stop
                }
            }
            catch {
                $rollbackErrors += "Failed to restore the backup: $($_.Exception.Message)"
            }
        }
    }

    if ($rollbackErrors.Count -gt 0) {
        throw ($rollbackErrors -join '; ')
    }
}

function Invoke-Apply {
    param([string]$ApplyRequestPath)

    $workRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
    if ([System.IO.Path]::GetFullPath($ApplyRequestPath) -ine (Join-Path -Path $workRoot -ChildPath 'apply-request.json')) {
        throw 'The apply request must be located in the helper work directory.'
    }
    $request = Get-Content -LiteralPath $ApplyRequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $transactionId = ([Guid]$request.transactionId).ToString()
    $appRoot = [System.IO.Path]::GetFullPath([string]$request.appRoot)
    $parent = Split-Path -Parent $workRoot
    $appName = Split-Path -Leaf $appRoot
    $expectedWorkRoot = Join-Path -Path $parent -ChildPath ".$appName-update"
    $requestStagingPath = Join-Path -Path $workRoot -ChildPath 'staging'
    $backupPath = Join-Path -Path $parent -ChildPath ".$appName-backup"
    if ((Split-Path -Parent $appRoot) -ine $parent -or $workRoot -ine $expectedWorkRoot `
        -or [System.IO.Path]::GetFullPath([string]$request.workRoot) -ine $workRoot `
        -or [System.IO.Path]::GetFullPath([string]$request.stagingPath) -ine $requestStagingPath `
        -or [System.IO.Path]::GetFullPath([string]$request.backupPath) -ine $backupPath) {
        throw 'The portable update directory contract is invalid.'
    }
    $expectedVersion = [string]$request.expectedVersion
    $resultPath = Join-Path -Path $workRoot -ChildPath 'result.json'
    $launchablePath = Join-Path -Path $workRoot -ChildPath 'launchable.json'
    $markerPath = Join-Path -Path $backupPath -ChildPath '.parallax-update-backup'

    $appRootMoved = $false
    $stagingMoved = $false
    $dataMoved = $false
    $newProcess = $null
    $updateSucceeded = $false
    $rollbackSucceeded = $false

    try {
        Wait-ForOldProcess -ProcessId ([int]$request.processId)

        if (Test-Path -LiteralPath $resultPath) {
            Remove-Item -LiteralPath $resultPath -Force
        }
        if (Test-Path -LiteralPath $backupPath) {
            throw "The update backup path already exists: $backupPath"
        }

        Move-Item -LiteralPath $appRoot -Destination $backupPath
        $appRootMoved = $true

        $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($markerPath, $transactionId, $utf8WithoutBom)

        Move-Item -LiteralPath $requestStagingPath -Destination $appRoot
        $stagingMoved = $true

        $backupDataPath = Join-Path -Path $backupPath -ChildPath 'data'
        $newDataPath = Join-Path -Path $appRoot -ChildPath 'data'
        if (Test-Path -LiteralPath $backupDataPath) {
            if (Test-Path -LiteralPath $newDataPath) {
                throw 'The staged application unexpectedly contains a data directory.'
            }
            Move-Item -LiteralPath $backupDataPath -Destination $newDataPath
            $dataMoved = $true
        }

        $launchable = @{ transactionId = $transactionId; version = $expectedVersion } | ConvertTo-Json
        $launchableTemporaryPath = "$launchablePath.tmp"
        [System.IO.File]::WriteAllText($launchableTemporaryPath, $launchable, $utf8WithoutBom)
        Move-Item -LiteralPath $launchableTemporaryPath -Destination $launchablePath -Force

        $executablePath = Join-Path -Path $appRoot -ChildPath 'Parallax.exe'
        $newProcess = Start-Process -FilePath $executablePath -WorkingDirectory $appRoot -PassThru
        Wait-ForNewProcessResult -Process $newProcess -ResultPath $resultPath -ExpectedVersion $expectedVersion `
            -TransactionId $transactionId
        $updateSucceeded = $true
    }
    catch {
        $message = $_.Exception.Message
        try {
            Invoke-UpdateRollback -AppRoot $appRoot -BackupPath $backupPath `
                -AppRootMoved $appRootMoved -StagingMoved $stagingMoved -DataMoved $dataMoved -NewProcess $newProcess
            $rollbackSucceeded = $true
        }
        catch {
            $message = "$message; rollback also reported: $($_.Exception.Message)"
        }

        Write-ApplyResult -ResultPath $resultPath -State 'rolled-back' -Version $expectedVersion `
            -Message $message -RollbackResult -RollbackComplete $rollbackSucceeded -TransactionId $transactionId
        if ($rollbackSucceeded) {
            Remove-Item -LiteralPath $ApplyRequestPath -Force -ErrorAction Stop
            $oldExecutablePath = Join-Path -Path $appRoot -ChildPath 'Parallax.exe'
            $oldProcess = Start-Process -FilePath $oldExecutablePath -WorkingDirectory $appRoot -PassThru
            Wait-ForResultConsumption -Process $oldProcess -ResultPath $resultPath
        }
    }

    if ($updateSucceeded) {
        $committed = @{ version = $expectedVersion; transactionId = $transactionId; helperPid = $PID } | ConvertTo-Json
        $committedPath = Join-Path -Path $workRoot -ChildPath 'success-committed.json'
        $committedTemporaryPath = "$committedPath.tmp"
        [System.IO.File]::WriteAllText($committedTemporaryPath, $committed, $utf8WithoutBom)
        Move-Item -LiteralPath $committedTemporaryPath -Destination $committedPath -Force
        Remove-UpdateArtifacts -WorkRoot $workRoot -BackupPath $backupPath -TransactionId $transactionId -IncludeBackup
    }
    elseif ($rollbackSucceeded) {
        Remove-UpdateArtifacts -WorkRoot $workRoot -BackupPath $backupPath -TransactionId $transactionId
    }
}

switch ($Mode) {
    'Extract' {
        if ([string]::IsNullOrWhiteSpace($ZipPath) -or [string]::IsNullOrWhiteSpace($StagingPath)) {
            throw 'Extract mode requires ZipPath and StagingPath.'
        }
        Expand-Archive -LiteralPath $ZipPath -DestinationPath $StagingPath -Force
    }
    'Apply' {
        if ([string]::IsNullOrWhiteSpace($RequestPath)) {
            throw 'Apply mode requires RequestPath.'
        }
        Invoke-Apply -ApplyRequestPath $RequestPath
    }
}
