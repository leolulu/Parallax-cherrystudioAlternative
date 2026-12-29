import { describe, expect, it } from 'vitest'
import type { UpdateManifest } from '../shared/update'
import { isNewerVersion, parseUpdateManifest } from './update-manifest'

function manifestForVersion(version = '0.5.10'): UpdateManifest {
  const zipName = `Parallax-${version}-win-x64.zip`
  return {
    schemaVersion: 1,
    version,
    zipName,
    zipUrl: `https://github.com/leolulu/Parallax-cherrystudioAlternative/releases/download/v${version}/${zipName}`,
    zipSize: 123_456_789,
    sha256: 'a'.repeat(64),
    releaseUrl: `https://github.com/leolulu/Parallax-cherrystudioAlternative/releases/tag/v${version}`,
    publishedAt: '2026-12-29T12:30:00.000Z',
  }
}

describe('parseUpdateManifest', () => {
  it('accepts a valid unsigned manifest without any key material', () => {
    const manifest = manifestForVersion()
    expect(parseUpdateManifest(manifest)).toEqual(manifest)
    expect(manifest).not.toHaveProperty('signature')
    expect(manifest).not.toHaveProperty('keyId')
  })

  it('enforces the strict schema and rejects legacy signing fields', () => {
    const manifest = manifestForVersion()
    expect(() => parseUpdateManifest({ ...manifest, extra: true })).toThrow('schema')
    expect(() => parseUpdateManifest({ ...manifest, signature: 'legacy' })).toThrow('schema')
    expect(() => parseUpdateManifest({ ...manifest, keyId: 'legacy' })).toThrow('schema')
    expect(() => parseUpdateManifest({ ...manifest, schemaVersion: 2 })).toThrow('schema')
    const { sha256: _sha256, ...missingHash } = manifest
    expect(() => parseUpdateManifest(missingHash)).toThrow('schema')
  })

  it('rejects non-object and non-plain-object values', () => {
    for (const value of [null, [], 'manifest', 1, new Date()]) {
      expect(() => parseUpdateManifest(value)).toThrow()
    }
  })

  it.each(['0.5.10-beta.1', '0.5.10+build.7', '0.5', '00.5.10'])('rejects non-release version %s', (version) => {
    expect(() => parseUpdateManifest(manifestForVersion(version))).toThrow('semantic version')
  })

  it('pins every release field to the version and official repository', () => {
    const manifest = manifestForVersion()
    expect(() => parseUpdateManifest({ ...manifest, zipName: 'other.zip' })).toThrow('zipName')
    expect(() => parseUpdateManifest({ ...manifest, zipUrl: manifest.zipUrl.replace('github.com', 'example.com') })).toThrow(
      'zipUrl',
    )
    expect(() => parseUpdateManifest({ ...manifest, releaseUrl: manifest.releaseUrl.replace('github.com', 'example.com') })).toThrow(
      'releaseUrl',
    )
  })

  it.each([0, -1, 1.5, 2 * 1024 * 1024 * 1024 + 1])('rejects invalid zipSize %s', (zipSize) => {
    expect(() => parseUpdateManifest({ ...manifestForVersion(), zipSize })).toThrow('zipSize')
  })

  it('rejects malformed hashes and publication dates', () => {
    expect(() => parseUpdateManifest({ ...manifestForVersion(), sha256: 'abc' })).toThrow('sha256')
    expect(() => parseUpdateManifest({ ...manifestForVersion(), sha256: 'A'.repeat(64) })).toThrow('sha256')
    expect(() => parseUpdateManifest({ ...manifestForVersion(), publishedAt: 'not-a-date' })).toThrow('publishedAt')
  })
})

describe('isNewerVersion', () => {
  it('compares each numeric component instead of comparing strings', () => {
    expect(isNewerVersion('0.5.10', '0.5.9')).toBe(true)
    expect(isNewerVersion('0.6.0', '0.5.99')).toBe(true)
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true)
    expect(isNewerVersion('0.5.9', '0.5.10')).toBe(false)
    expect(isNewerVersion('0.5.10', '0.5.10')).toBe(false)
    expect(isNewerVersion('999999999999999999999.0.0', '2.0.0')).toBe(true)
  })

  it('rejects pre-release, build, and malformed versions', () => {
    expect(isNewerVersion('1.0.0-beta.1', '0.9.0')).toBe(false)
    expect(isNewerVersion('1.0.0+build.1', '0.9.0')).toBe(false)
    expect(isNewerVersion('1.0.0', '0.9.0-beta.1')).toBe(false)
    expect(isNewerVersion('v1.0.0', '0.9.0')).toBe(false)
  })
})
