import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseUpdateManifest } from '../src/main/update-manifest.ts'

async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function createUpdateManifest({ version, zipPath, repositoryUrl, publishedAt }) {
  const zipName = `Parallax-${version}-win-x64.zip`
  const [{ size: zipSize }, sha256] = await Promise.all([stat(zipPath), sha256File(zipPath)])
  return parseUpdateManifest({
    schemaVersion: 1,
    version,
    zipName,
    zipUrl: `${repositoryUrl}/releases/download/v${version}/${zipName}`,
    zipSize,
    sha256,
    releaseUrl: `${repositoryUrl}/releases/tag/v${version}`,
    publishedAt,
  })
}

async function main() {
  const packageJson = JSON.parse(await readFile(resolve('package.json'), 'utf8'))
  const version = packageJson.version
  const repositoryUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY
      ? `${process.env.GITHUB_SERVER_URL.replace(/\/$/, '')}/${process.env.GITHUB_REPOSITORY}`
      : packageJson.repository.url.replace(/\.git$/, '').replace(/\/$/, '')
  const manifest = await createUpdateManifest({
    version,
    zipPath: join(resolve('release'), `Parallax-${version}-win-x64.zip`),
    repositoryUrl,
    publishedAt: new Date().toISOString(),
  })
  await writeFile(resolve('release/update.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`Generated and validated unsigned update.json for Parallax ${version}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
