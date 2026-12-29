import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const TAG_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function parseVersion(value, pattern, label) {
  const match = pattern.exec(value)
  if (!match) throw new Error(`Invalid ${label}: ${value}`)
  return match.slice(1).map((part) => BigInt(part))
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] < right[index]) return -1
    if (left[index] > right[index]) return 1
  }
  return 0
}

function formatVersion(version) {
  return version.join('.')
}

function nextPatch(version) {
  return [version[0], version[1], version[2] + 1n]
}

function highestTaggedVersion(tags) {
  const versions = tags
    .filter((tag) => TAG_PATTERN.test(tag))
    .map((tag) => parseVersion(tag, TAG_PATTERN, 'release tag'))
  if (!versions.length) return undefined
  return versions.reduce((highest, version) =>
    compareVersions(version, highest) > 0 ? version : highest,
  )
}

export function resolveReleaseVersion({ baselineVersion, tags = [], currentCommitTags = [] }) {
  const baseline = parseVersion(baselineVersion, VERSION_PATTERN, 'package.json version')
  const current = highestTaggedVersion(currentCommitTags)
  if (current) return formatVersion(current)

  const highest = highestTaggedVersion(tags)
  if (!highest) return formatVersion(nextPatch(baseline))
  if (compareVersions(baseline, highest) > 0) return formatVersion(baseline)
  return formatVersion(nextPatch(highest))
}

export function replacePackageVersion(source, version) {
  JSON.parse(source)
  parseVersion(version, VERSION_PATTERN, 'release version')
  let replacements = 0
  const updated = source.replace(/("version"\s*:\s*")[^"]*(")/, (_match, prefix, suffix) => {
    replacements += 1
    return `${prefix}${version}${suffix}`
  })
  if (replacements !== 1 || JSON.parse(updated).version !== version) {
    throw new Error('Could not update the top-level package.json version.')
  }
  return updated
}

function gitTags(args) {
  return execFileSync('git', ['tag', ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split(/\r?\n/)
    .filter(Boolean)
}

function main() {
  const packagePath = resolve('package.json')
  const source = readFileSync(packagePath, 'utf8')
  const packageJson = JSON.parse(source)
  const version = resolveReleaseVersion({
    baselineVersion: packageJson.version,
    tags: gitTags(['--list']),
    currentCommitTags: gitTags(['--points-at', 'HEAD']),
  })

  writeFileSync(packagePath, replacePackageVersion(source, version))
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `VERSION=${version}\n`)
  }
  console.log(`Allocated Parallax ${version} (tag v${version}).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
