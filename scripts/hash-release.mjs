import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const releaseDir = join(process.cwd(), 'release')
const files = (await readdir(releaseDir)).filter((name) => name.endsWith('.zip')).sort()
if (!files.length) throw new Error('No portable ZIP was found in release/')
const lines = []
for (const name of files) {
  const hash = createHash('sha256').update(await readFile(join(releaseDir, name))).digest('hex')
  lines.push(`${hash}  ${name}`)
}
await writeFile(join(releaseDir, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`)
console.log(`Hashed ${files.length} portable ZIP artifact(s).`)
