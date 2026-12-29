import { open, type FileHandle } from 'node:fs/promises'
import { TextDecoder } from 'node:util'

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50
const EOCD_MINIMUM_SIZE = 22
const MAX_ZIP_COMMENT_SIZE = 65_535
const MAX_ENTRIES = 4096
const MAX_TOTAL_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024
const MAX_COMPRESSION_RATIO = 1000
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|^con(?:in|out)\$$/i
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

export interface PortableZipInspection {
  entries: Array<{ name: string; directory: boolean }>
  totalUncompressedBytes: number
}

/** Throws when a ZIP entry cannot be represented as a safe relative Windows path. */
export function validatePortableZipEntryPath(name: string): void {
  if (name.length === 0) throw new Error('ZIP entry path must not be empty')
  if (CONTROL_CHARACTERS.test(name)) throw new Error('ZIP entry path contains control characters')
  if (name.includes('\\')) throw new Error('ZIP entry path must use forward slashes')
  if (name.startsWith('/')) throw new Error('ZIP entry path must be relative')
  if (name.includes(':')) throw new Error('ZIP entry path must not contain a drive or alternate data stream')

  const directory = name.endsWith('/')
  const pathWithoutDirectorySlash = directory ? name.slice(0, -1) : name
  if (pathWithoutDirectorySlash.length === 0) throw new Error('ZIP entry path must be relative')

  const segments = pathWithoutDirectorySlash.split('/')
  if (segments[0].toLowerCase() === 'data') throw new Error('Portable ZIP must not contain user data')
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error('ZIP entry path contains an empty or traversal segment')
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new Error('ZIP entry path has a trailing dot or space')
    }
    if (WINDOWS_DEVICE_NAME.test(segment)) throw new Error('ZIP entry path uses a reserved Windows device name')
  }
}

async function readExactly(file: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) throw new Error('Unexpected end of ZIP file')
    offset += bytesRead
  }
  return buffer
}

function rejectZip64Extra(extra: Buffer): void {
  let offset = 0
  while (offset + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(offset)
    const size = extra.readUInt16LE(offset + 2)
    offset += 4
    if (offset + size > extra.length) throw new Error('Malformed ZIP extra field')
    if (headerId === 0x0001) throw new Error('ZIP64 archives are not supported')
    offset += size
  }
  if (offset !== extra.length) throw new Error('Malformed ZIP extra field')
}

/**
 * Reads only the EOCD tail and individual central-directory records. ZIP contents and the
 * central directory as a whole are never loaded into memory.
 */
export async function inspectPortableZip(filePath: string): Promise<PortableZipInspection> {
  const file = await open(filePath, 'r')
  try {
    const { size: fileSize } = await file.stat()
    if (fileSize < EOCD_MINIMUM_SIZE) throw new Error('ZIP end of central directory was not found')

    const tailSize = Math.min(fileSize, EOCD_MINIMUM_SIZE + MAX_ZIP_COMMENT_SIZE)
    const tailPosition = fileSize - tailSize
    const tail = await readExactly(file, tailSize, tailPosition)
    let eocdTailOffset = -1
    for (let offset = tail.length - EOCD_MINIMUM_SIZE; offset >= 0; offset -= 1) {
      if (tail.readUInt32LE(offset) !== EOCD_SIGNATURE) continue
      const commentLength = tail.readUInt16LE(offset + 20)
      if (offset + EOCD_MINIMUM_SIZE + commentLength === tail.length) {
        eocdTailOffset = offset
        break
      }
    }
    if (eocdTailOffset < 0) throw new Error('ZIP end of central directory was not found')

    const eocdPosition = tailPosition + eocdTailOffset
    const eocd = tail.subarray(eocdTailOffset, eocdTailOffset + EOCD_MINIMUM_SIZE)
    const diskNumber = eocd.readUInt16LE(4)
    const centralDirectoryDisk = eocd.readUInt16LE(6)
    const entriesOnDisk = eocd.readUInt16LE(8)
    const entryCount = eocd.readUInt16LE(10)
    const centralDirectorySize = eocd.readUInt32LE(12)
    const centralDirectoryOffset = eocd.readUInt32LE(16)

    if (diskNumber !== 0 || centralDirectoryDisk !== 0 || entriesOnDisk !== entryCount) {
      throw new Error('Multi-disk ZIP archives are not supported')
    }
    if (
      entryCount === 0xffff ||
      centralDirectorySize === 0xffffffff ||
      centralDirectoryOffset === 0xffffffff
    ) {
      throw new Error('ZIP64 archives are not supported')
    }
    if (eocdPosition >= 20) {
      const locator = await readExactly(file, 20, eocdPosition - 20)
      if (locator.readUInt32LE(0) === ZIP64_LOCATOR_SIGNATURE) throw new Error('ZIP64 archives are not supported')
    }
    if (entryCount > MAX_ENTRIES) throw new Error(`ZIP contains more than ${MAX_ENTRIES} entries`)
    if (
      centralDirectoryOffset > eocdPosition ||
      centralDirectorySize > eocdPosition - centralDirectoryOffset ||
      centralDirectoryOffset + centralDirectorySize !== eocdPosition
    ) {
      throw new Error('ZIP central directory has invalid bounds')
    }

    const entries: Array<{ name: string; directory: boolean }> = []
    const seen = new Set<string>()
    let totalUncompressedBytes = 0
    let cursor = centralDirectoryOffset
    let hasExecutable = false
    let hasAppAsar = false

    for (let index = 0; index < entryCount; index += 1) {
      if (cursor + 46 > centralDirectoryOffset + centralDirectorySize) {
        throw new Error('ZIP central directory ended unexpectedly')
      }
      const header = await readExactly(file, 46, cursor)
      if (header.readUInt32LE(0) !== CENTRAL_DIRECTORY_SIGNATURE) {
        throw new Error('Invalid ZIP central directory entry')
      }

      const flags = header.readUInt16LE(8)
      const compressionMethod = header.readUInt16LE(10)
      const compressedSize = header.readUInt32LE(20)
      const uncompressedSize = header.readUInt32LE(24)
      const nameLength = header.readUInt16LE(28)
      const extraLength = header.readUInt16LE(30)
      const commentLength = header.readUInt16LE(32)
      const diskStart = header.readUInt16LE(34)
      const externalAttributes = header.readUInt32LE(38)
      const localHeaderOffset = header.readUInt32LE(42)

      if (diskStart !== 0) throw new Error('Multi-disk ZIP archives are not supported')
      if (
        compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        throw new Error('ZIP64 archives are not supported')
      }
      if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) throw new Error('Encrypted ZIP entries are not supported')
      if (compressionMethod !== 0 && compressionMethod !== 8) {
        throw new Error('Only stored and deflated ZIP entries are supported')
      }
      if (localHeaderOffset + 30 > centralDirectoryOffset) throw new Error('ZIP local header has invalid bounds')

      const variableLength = nameLength + extraLength
      if (cursor + 46 + variableLength + commentLength > centralDirectoryOffset + centralDirectorySize) {
        throw new Error('ZIP central directory entry has invalid bounds')
      }
      const nameAndExtra = await readExactly(file, variableLength, cursor + 46)
      const nameBytes = nameAndExtra.subarray(0, nameLength)
      const extra = nameAndExtra.subarray(nameLength)
      rejectZip64Extra(extra)

      const localHeader = await readExactly(file, 30, localHeaderOffset)
      if (localHeader.readUInt32LE(0) !== 0x04034b50) throw new Error('Invalid ZIP local file header')
      const localFlags = localHeader.readUInt16LE(6)
      const localCompressionMethod = localHeader.readUInt16LE(8)
      const localNameLength = localHeader.readUInt16LE(26)
      const localExtraLength = localHeader.readUInt16LE(28)
      if (localHeaderOffset + 30 + localNameLength + localExtraLength > centralDirectoryOffset) {
        throw new Error('ZIP local header has invalid bounds')
      }
      if ((localFlags & 0x0041) !== (flags & 0x0041)) {
        throw new Error('ZIP local and central encryption flags do not match')
      }
      if (localCompressionMethod !== compressionMethod) {
        throw new Error('ZIP local and central compression methods do not match')
      }
      const localNameBytes = await readExactly(file, localNameLength, localHeaderOffset + 30)
      if (!localNameBytes.equals(nameBytes)) throw new Error('ZIP local and central entry names do not match')

      const utf8 = (flags & 0x0800) !== 0
      if (!utf8 && nameBytes.some((byte) => byte >= 0x80)) {
        throw new Error('Non-UTF-8 ZIP entry names are not supported')
      }
      let name: string
      try {
        name = utf8Decoder.decode(nameBytes)
      } catch {
        throw new Error('ZIP entry name is not valid UTF-8')
      }
      validatePortableZipEntryPath(name)

      const unixMode = externalAttributes >>> 16
      const directory = name.endsWith('/') || (externalAttributes & 0x10) !== 0 || (unixMode & 0xf000) === 0x4000
      if ((unixMode & 0xf000) === 0xa000 || (externalAttributes & 0x400) !== 0) {
        throw new Error('Symbolic-link and reparse-point ZIP entries are not supported')
      }
      if (compressionMethod === 0 && compressedSize !== uncompressedSize) {
        throw new Error('Stored ZIP entry has inconsistent sizes')
      }
      if (uncompressedSize > 0 && compressedSize === 0) throw new Error('ZIP entry has an invalid compression ratio')
      if (uncompressedSize > compressedSize * MAX_COMPRESSION_RATIO) {
        throw new Error('ZIP entry has an abnormal compression ratio')
      }

      totalUncompressedBytes += uncompressedSize
      if (totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('ZIP expands beyond the 1 GiB limit')
      }

      const duplicateKey = (directory ? name.slice(0, -1) : name).toLowerCase()
      if (seen.has(duplicateKey)) throw new Error('ZIP contains duplicate case-insensitive paths')
      seen.add(duplicateKey)

      if (!directory && name.toLowerCase() === 'parallax.exe') hasExecutable = true
      if (!directory && name.toLowerCase() === 'resources/app.asar') hasAppAsar = true
      entries.push({ name, directory })
      cursor += 46 + variableLength + commentLength
    }

    if (cursor !== centralDirectoryOffset + centralDirectorySize) {
      throw new Error('ZIP central directory contains unprocessed records')
    }
    if (!hasExecutable || !hasAppAsar) throw new Error('Portable ZIP must contain Parallax.exe and resources/app.asar')
    return { entries, totalUncompressedBytes }
  } finally {
    await file.close()
  }
}
