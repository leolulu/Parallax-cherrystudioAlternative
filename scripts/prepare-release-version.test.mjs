import { expect, it } from 'vitest'
import { replacePackageVersion, resolveReleaseVersion } from './prepare-release-version.mjs'

it('the first formal release after the 0.5.0 baseline is 0.5.1', () => {
  expect(resolveReleaseVersion({ baselineVersion: '0.5.0' })).toBe('0.5.1')
})

it('formal tags are ordered numerically, so 0.5.10 follows 0.5.9', () => {
  expect(
    resolveReleaseVersion({
      baselineVersion: '0.5.0',
      tags: ['v0.5.2', 'v0.5.10', 'v0.5.9'],
    }),
  ).toBe('0.5.11')
})

it('a baseline newer than every formal tag is used unchanged', () => {
  expect(
    resolveReleaseVersion({
      baselineVersion: '0.6.0',
      tags: ['v0.5.10', 'v0.4.9'],
    }),
  ).toBe('0.6.0')
})

it('a formal tag on the current commit makes reruns idempotent', () => {
  const input = {
    baselineVersion: '0.5.0',
    tags: ['v0.5.11', 'v0.5.12'],
    currentCommitTags: ['v0.5.11'],
  }
  expect(resolveReleaseVersion(input)).toBe('0.5.11')
  expect(resolveReleaseVersion(input)).toBe('0.5.11')
})

it('only exact vX.Y.Z tags participate in version allocation', () => {
  expect(
    resolveReleaseVersion({
      baselineVersion: '0.5.0',
      tags: ['0.5.9', 'v0.5', 'v0.5.09', 'v0.5.9-rc.1', 'v0.5.9.1', 'dev-abc'],
    }),
  ).toBe('0.5.1')
})

it('package version replacement preserves unrelated source formatting', () => {
  const source = '{\n  "name": "parallax",\n  "version": "0.5.0",\n  "private": true\n}\n'
  expect(replacePackageVersion(source, '0.5.1')).toBe(
    '{\n  "name": "parallax",\n  "version": "0.5.1",\n  "private": true\n}\n',
  )
  expect(replacePackageVersion(source, '0.5.0')).toBe(source)
})
