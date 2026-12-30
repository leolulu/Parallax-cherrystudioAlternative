export const UPDATE_MANIFEST_URL =
  'https://github.com/leolulu/Parallax-cherrystudioAlternative/releases/latest/download/update.json'

export interface UpdateManifest {
  schemaVersion: 1
  version: string
  zipName: string
  zipUrl: string
  zipSize: number
  sha256: string
  releaseUrl: string
  publishedAt: string
}

export interface UpdateProgress {
  receivedBytes: number
  totalBytes: number
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'current'
  | 'downloading'
  | 'ready'
  | 'applying'
  | 'updated'
  | 'rolled-back'
  | 'error'

export interface UpdateStatus {
  state: UpdateState
  currentVersion: string
  availableVersion?: string
  releaseUrl?: string
  progress?: UpdateProgress
  message?: string
}

export interface UpdateApplyRequest {
  appRoot: string
  stagingPath: string
  backupPath: string
  workRoot: string
  processId: number
  expectedVersion: string
  transactionId?: string
}

export interface UpdateApplyResult {
  state: 'success' | 'rolled-back'
  version: string
  message?: string
  rollbackComplete?: boolean
  transactionId?: string
  helperPid?: number
}
