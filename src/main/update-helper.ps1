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
        [string]$Message
    )

    $result = [ordered]@{
        state = $State
        version = $Version
    }
    if (-not [string]::IsNullOrEmpty($Message)) {
        $result.message = $Message
    }

    $json = $result | ConvertTo-Json
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($ResultPath, $json, $utf8WithoutBom)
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
        [string]$ExpectedVersion
    )

    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    while ($stopwatch.ElapsedMilliseconds -lt 60000) {
        if (Test-Path -LiteralPath $ResultPath -PathType Leaf) {
            try {
                $result = Get-Content -LiteralPath $ResultPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($result.state -eq 'success' -and $result.version -eq $ExpectedVersion) {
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
        }
        catch {
            $rollbackErrors += "Failed to stop the new process: $($_.Exception.Message)"
            $canRemoveNewRoot = $false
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

    $request = Get-Content -LiteralPath $ApplyRequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $appRoot = [string]$request.appRoot
    $requestStagingPath = [string]$request.stagingPath
    $backupPath = [string]$request.backupPath
    $workRoot = [string]$request.workRoot
    $expectedVersion = [string]$request.expectedVersion
    $resultPath = Join-Path -Path $workRoot -ChildPath 'result.json'
    $markerPath = Join-Path -Path $backupPath -ChildPath '.parallax-update-backup'

    $appRootMoved = $false
    $stagingMoved = $false
    $dataMoved = $false
    $newProcess = $null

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

        New-Item -LiteralPath $markerPath -ItemType File -Force | Out-Null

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

        $executablePath = Join-Path -Path $appRoot -ChildPath 'Parallax.exe'
        $newProcess = Start-Process -FilePath $executablePath -WorkingDirectory $appRoot -PassThru
        Wait-ForNewProcessResult -Process $newProcess -ResultPath $resultPath -ExpectedVersion $expectedVersion
    }
    catch {
        $message = $_.Exception.Message
        try {
            Invoke-UpdateRollback -AppRoot $appRoot -BackupPath $backupPath `
                -AppRootMoved $appRootMoved -StagingMoved $stagingMoved -DataMoved $dataMoved -NewProcess $newProcess
        }
        catch {
            $message = "$message; rollback also reported: $($_.Exception.Message)"
        }

        try {
            Write-ApplyResult -ResultPath $resultPath -State 'rolled-back' -Version $expectedVersion -Message $message
        }
        finally {
            Remove-Item -LiteralPath $ApplyRequestPath -Force -ErrorAction SilentlyContinue
            $oldExecutablePath = Join-Path -Path $appRoot -ChildPath 'Parallax.exe'
            Start-Process -FilePath $oldExecutablePath -WorkingDirectory $appRoot
        }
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
