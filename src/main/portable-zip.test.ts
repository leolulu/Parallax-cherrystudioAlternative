import { deflateRawSync } from 'node:zlib'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inspectPortableZip, validatePortableZipEntryPath } from './portable-zip'

interface FixtureEntry {
  name: string
  data?: Buffer
  compressedData?: Buffer
  compressedSize?: number
  uncompressedSize?: number
  method?: number
  flags?: number
  externalAttributes?: number
  diskStart?: number
  zip64Extra?: boolean
  localName?: string
  localFlags?: number
  localMethod?: number
  localHeaderOffset?: number
}

interface FixtureOptions {
  zip64?: boolean
  multiDisk?: boolean
  entryCount?: number
}

function requiredEntries(): FixtureEntry[] {
  return [
    { name: 'Parallax.exe', data: Buffer.from('executable') },
    { name: 'resources/app.asar', data: Buffer.from('application archive') },
  ]
}

function makeZip(entries: FixtureEntry[], options: FixtureOptions = {}): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8')
    const data = entry.data ?? Buffer.alloc(0)
    const method = entry.method ?? 0
    const compressed = entry.compressedData ?? (method === 8 ? deflateRawSync(data) : data)
    const flags = entry.flags ?? 0x0800
    const compressedSize = entry.compressedSize ?? compressed.length
    const uncompressedSize = entry.uncompressedSize ?? data.length
    const extra = entry.zip64Extra ? Buffer.from([1, 0, 0, 0]) : Buffer.alloc(0)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(entry.localFlags ?? flags, 6)
    local.writeUInt16LE(entry.localMethod ?? method, 8)
    local.writeUInt32LE(compressedSize, 18)
    local.writeUInt32LE(uncompressedSize, 22)
    local.writeUInt16LE(localName.length, 26)
    local.writeUInt16LE(extra.length, 28)
    localParts.push(local, localName, extra, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(compressedSize, 20)
    central.writeUInt32LE(uncompressedSize, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(entry.diskStart ?? 0, 34)
    central.writeUInt32LE((entry.externalAttributes ?? 0) >>> 0, 38)
    central.writeUInt32LE(entry.localHeaderOffset ?? localOffset, 42)
    centralParts.push(central, name, extra)
    localOffset += local.length + localName.length + extra.length + compressed.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(options.multiDisk ? 1 : 0, 4)
  eocd.writeUInt16LE(options.multiDisk ? 1 : 0, 6)
  eocd.writeUInt16LE(options.entryCount ?? entries.length, 8)
  eocd.writeUInt16LE(options.entryCount ?? entries.length, 10)
  eocd.writeUInt32LE(options.zip64 ? 0xffffffff : centralDirectory.length, 12)
  eocd.writeUInt32LE(options.zip64 ? 0xffffffff : localOffset, 16)
  return Buffer.concat([...localParts, centralDirectory, eocd])
}

let directory: string
let archiveNumber = 0

beforeAll(async () => {
  const cache = join(process.cwd(), '.cache')
  await mkdir(cache, { recursive: true })
  directory = await mkdtemp(join(cache, 'portable-zip-'))
})

afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function inspect(entries: FixtureEntry[], options?: FixtureOptions) {
  archiveNumber += 1
  const file = join(directory, `archive-${archiveNumber}.zip`)
  await writeFile(file, makeZip(entries, options))
  return inspectPortableZip(file)
}

describe('validatePortableZipEntryPath', () => {
  it.each(['Parallax.exe', 'resources/app.asar', 'resources/', '.well-known/file.txt'])(
    'accepts safe relative path %s',
    (name) => expect(() => validatePortableZipEntryPath(name)).not.toThrow(),
  )

  it.each([
    '../outside.txt',
    'resources/../../outside.txt',
    './Parallax.exe',
    '/absolute/path',
    'C:/absolute/path',
    'C:relative.txt',
    'data',
    'DATA/',
    'data/user.db',
    'resources\\app.asar',
    'resources//app.asar',
    'resources/app.asar:evil',
    'NUL',
    'folder/con.txt',
    'folder/COM1/file',
    'folder/CONIN$/file',
    'folder./file',
    'folder /file',
    'trailing.',
    'trailing ',
    'bad\nname',
    'bad\u0085name',
    '',
  ])('rejects malicious or non-Windows path %j', (name) => {
    expect(() => validatePortableZipEntryPath(name)).toThrow()
  })
})

describe('inspectPortableZip', () => {
  it('reads entries and the total expanded size without requiring directory entries', async () => {
    await expect(inspect(requiredEntries())).resolves.toEqual({
      entries: [
        { name: 'Parallax.exe', directory: false },
        { name: 'resources/app.asar', directory: false },
      ],
      totalUncompressedBytes: Buffer.byteLength('executable') + Buffer.byteLength('application archive'),
    })
  })

  it('supports directories and deflated entries', async () => {
    const result = await inspect([
      { name: 'resources/', data: Buffer.alloc(0) },
      { name: 'Parallax.exe', data: Buffer.from('executable') },
      { name: 'resources/app.asar', data: Buffer.alloc(8192, 1), method: 8 },
    ])
    expect(result.entries[0]).toEqual({ name: 'resources/', directory: true })
    expect(result.totalUncompressedBytes).toBe(8192 + Buffer.byteLength('executable'))
  })

  it('rejects path traversal during archive inspection', async () => {
    await expect(inspect([...requiredEntries(), { name: '../escape.txt' }])).rejects.toThrow('traversal')
  })

  it('rejects update packages containing top-level user data', async () => {
    await expect(inspect([...requiredEntries(), { name: 'data/user.db' }])).rejects.toThrow('user data')
  })

  it('rejects case-insensitive duplicates and file/directory aliases', async () => {
    await expect(inspect([...requiredEntries(), { name: 'PARALLAX.EXE' }])).rejects.toThrow('duplicate')
    await expect(
      inspect([...requiredEntries(), { name: 'folder' }, { name: 'FOLDER/', data: Buffer.alloc(0) }]),
    ).rejects.toThrow('duplicate')
  })

  it('rejects ZIP64 markers and ZIP64 extra fields', async () => {
    await expect(inspect(requiredEntries(), { zip64: true })).rejects.toThrow('ZIP64')
    await expect(
      inspect([
        { name: 'Parallax.exe', data: Buffer.from('executable'), zip64Extra: true },
        { name: 'resources/app.asar', data: Buffer.from('asar') },
      ]),
    ).rejects.toThrow('ZIP64')
  })

  it('rejects multi-disk EOCD and entry metadata', async () => {
    await expect(inspect(requiredEntries(), { multiDisk: true })).rejects.toThrow('Multi-disk')
    await expect(
      inspect([{ name: 'Parallax.exe', data: Buffer.from('exe'), diskStart: 1 }, requiredEntries()[1]]),
    ).rejects.toThrow('Multi-disk')
  })

  it('rejects encryption and compression methods other than stored/deflate', async () => {
    await expect(
      inspect([{ name: 'Parallax.exe', data: Buffer.from('exe'), flags: 0x0801 }, requiredEntries()[1]]),
    ).rejects.toThrow('Encrypted')
    await expect(
      inspect([{ name: 'Parallax.exe', data: Buffer.from('exe'), method: 12 }, requiredEntries()[1]]),
    ).rejects.toThrow('stored and deflated')
  })

  it('rejects Unix symlinks and Windows reparse points', async () => {
    const symlinkAttributes = (0o120777 << 16) >>> 0
    await expect(
      inspect([{ name: 'Parallax.exe', data: Buffer.from('exe'), externalAttributes: symlinkAttributes }, requiredEntries()[1]]),
    ).rejects.toThrow('Symbolic-link')
    await expect(
      inspect([{ name: 'Parallax.exe', data: Buffer.from('exe'), externalAttributes: 0x400 }, requiredEntries()[1]]),
    ).rejects.toThrow('reparse-point')
  })

  it('rejects local file names that differ from central directory names', async () => {
    await expect(
      inspect([
        { name: 'Parallax.exe', localName: 'Parallay.exe', data: Buffer.from('exe') },
        requiredEntries()[1],
      ]),
    ).rejects.toThrow('entry names do not match')
  })

  it('rejects local header offsets outside the local-file region', async () => {
    await expect(
      inspect([
        { name: 'Parallax.exe', localHeaderOffset: 0x7fffffff, data: Buffer.from('exe') },
        requiredEntries()[1],
      ]),
    ).rejects.toThrow('local header has invalid bounds')
  })

  it('rejects local encryption flags and compression methods that differ from central metadata', async () => {
    await expect(
      inspect([{ name: 'Parallax.exe', localFlags: 0x0801, data: Buffer.from('exe') }, requiredEntries()[1]]),
    ).rejects.toThrow('encryption flags do not match')
    await expect(
      inspect([{ name: 'Parallax.exe', localMethod: 8, data: Buffer.from('exe') }, requiredEntries()[1]]),
    ).rejects.toThrow('compression methods do not match')
  })

  it('rejects excessive entry counts before reading their records', async () => {
    await expect(inspect(requiredEntries(), { entryCount: 4097 })).rejects.toThrow('4096')
  })

  it('rejects archives expanding beyond 1 GiB', async () => {
    const oversized = 1024 * 1024 * 1024 + 1
    await expect(
      inspect([
        { name: 'Parallax.exe', data: Buffer.from('x'), compressedSize: oversized, uncompressedSize: oversized },
        requiredEntries()[1],
      ]),
    ).rejects.toThrow('1 GiB')
  })

  it('rejects compression bombs and missing required application files', async () => {
    await expect(
      inspect([
        { name: 'Parallax.exe', data: Buffer.alloc(8 * 1024 * 1024), method: 8 },
        requiredEntries()[1],
      ]),
    ).rejects.toThrow('compression ratio')
    await expect(inspect([{ name: 'other.txt', data: Buffer.from('not an application') }])).rejects.toThrow(
      'Parallax.exe and resources/app.asar',
    )
  })
})
