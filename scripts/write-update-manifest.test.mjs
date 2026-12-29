import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseUpdateManifest } from '../src/main/update-manifest.ts'
import { createUpdateManifest } from './write-update-manifest.mjs'

const fixtureRoot = resolve('.cache/update-manifest-script-test')

afterEach(async () => {
  await rm(fixtureRoot, { recursive: true, force: true })
})

it('generates an unsigned manifest from the real ZIP size and SHA-256', async () => {
  await mkdir(fixtureRoot, { recursive: true })
  const zipPath = resolve(fixtureRoot, 'Parallax-0.5.10-win-x64.zip')
  const contents = Buffer.from('portable ZIP fixture')
  await writeFile(zipPath, contents)

  const manifest = await createUpdateManifest({
    version: '0.5.10',
    zipPath,
    repositoryUrl: 'https://github.com/leolulu/Parallax-cherrystudioAlternative',
    publishedAt: '2026-12-29T12:30:00.000Z',
  })

  expect(parseUpdateManifest(manifest)).toEqual(manifest)
  expect(manifest).toMatchObject({
    schemaVersion: 1,
    version: '0.5.10',
    zipName: 'Parallax-0.5.10-win-x64.zip',
    zipSize: contents.length,
    sha256: createHash('sha256').update(contents).digest('hex'),
  })
  expect(manifest).not.toHaveProperty('signature')
  expect(manifest).not.toHaveProperty('keyId')
})
