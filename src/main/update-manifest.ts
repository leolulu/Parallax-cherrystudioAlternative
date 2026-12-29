import type { UpdateManifest } from '../shared/update'

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_ZIP_SIZE = 2 * 1024 * 1024 * 1024
const RELEASE_ROOT = 'https://github.com/leolulu/Parallax-cherrystudioAlternative/releases'
const MANIFEST_KEYS = [
  'publishedAt',
  'releaseUrl',
  'schemaVersion',
  'sha256',
  'version',
  'zipName',
  'zipSize',
  'zipUrl',
] as const

function parseSemver(version: string): [bigint, bigint, bigint] | null {
  const match = SEMVER_PATTERN.exec(version)
  if (!match) return null
  return [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])]
}

function validateManifestShape(value: unknown): asserts value is UpdateManifest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Update manifest must be an object')
  }
  const prototype = Object.getPrototypeOf(value) as object | null
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Update manifest must be a plain object')

  const manifest = value as Record<string, unknown>
  const keys = Object.keys(manifest).sort()
  if (keys.length !== MANIFEST_KEYS.length || keys.some((key, index) => key !== MANIFEST_KEYS[index])) {
    throw new Error('Update manifest does not match schema version 1')
  }
  if (manifest.schemaVersion !== 1) throw new Error('Unsupported update manifest schema')

  for (const key of ['version', 'zipName', 'zipUrl', 'sha256', 'releaseUrl', 'publishedAt']) {
    if (typeof manifest[key] !== 'string') throw new Error(`Update manifest ${key} must be a string`)
  }
  if (typeof manifest.version !== 'string' || !parseSemver(manifest.version)) {
    throw new Error('Update manifest version must be an X.Y.Z semantic version')
  }

  const version = manifest.version
  const expectedZipName = `Parallax-${version}-win-x64.zip`
  if (manifest.zipName !== expectedZipName) throw new Error('Update manifest zipName does not match its version')
  if (manifest.zipUrl !== `${RELEASE_ROOT}/download/v${version}/${expectedZipName}`) {
    throw new Error('Update manifest zipUrl is not the expected release asset')
  }
  if (manifest.releaseUrl !== `${RELEASE_ROOT}/tag/v${version}`) {
    throw new Error('Update manifest releaseUrl is not the expected release tag')
  }
  if (
    typeof manifest.zipSize !== 'number' ||
    !Number.isInteger(manifest.zipSize) ||
    manifest.zipSize <= 0 ||
    manifest.zipSize > MAX_ZIP_SIZE
  ) {
    throw new Error('Update manifest zipSize must be a positive integer no larger than 2 GiB')
  }
  if (typeof manifest.sha256 !== 'string' || !SHA256_PATTERN.test(manifest.sha256)) {
    throw new Error('Update manifest sha256 must contain 64 lowercase hexadecimal characters')
  }
  if (
    typeof manifest.publishedAt !== 'string' ||
    !ISO_DATE_TIME_PATTERN.test(manifest.publishedAt) ||
    !Number.isFinite(Date.parse(manifest.publishedAt))
  ) {
    throw new Error('Update manifest publishedAt must be a valid ISO date-time')
  }
}

/** Validates the unsigned manifest contract; ZIP integrity is checked separately against its SHA-256. */
export function parseUpdateManifest(value: unknown): UpdateManifest {
  validateManifestShape(value)
  return value
}

/** Compares strict release versions; malformed or decorated versions are never considered newer. */
export function isNewerVersion(remote: string, current: string): boolean {
  const remoteParts = parseSemver(remote)
  const currentParts = parseSemver(current)
  if (!remoteParts || !currentParts) return false

  for (let index = 0; index < 3; index += 1) {
    if (remoteParts[index] > currentParts[index]) return true
    if (remoteParts[index] < currentParts[index]) return false
  }
  return false
}
