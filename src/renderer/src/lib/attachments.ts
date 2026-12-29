import JSZip from 'jszip'
import type { Attachment } from './types'

export const MAX_ATTACHMENT_FILES = 12
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024
export const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024
export const MAX_IMAGE_PIXELS = 40_000_000
export const MAX_EXTRACTED_CHARACTERS = 2_000_000
export const MAX_PDF_PAGES = 200
export const MAX_DOCX_ENTRIES = 2_000
export const MAX_DOCX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
export const MAX_DOCX_COMPRESSION_RATIO = 100

const WORD_PROCESSING_ML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const DOCX_DOCUMENT_ENTRY = 'word/document.xml'
const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number]

export interface DocxEntryMetadata {
  name: string
  compressedSize: number
  uncompressedSize: number
}

export interface DocxArchiveMetadata {
  entries: DocxEntryMetadata[]
  document: DocxEntryMetadata
  totalUncompressedSize: number
}

const TEXT_EXTENSIONS: Record<string, true> = {
  txt: true, text: true, md: true, markdown: true, json: true, jsonl: true,
  js: true, jsx: true, mjs: true, cjs: true, ts: true, tsx: true, mts: true,
  cts: true, py: true, pyw: true, rb: true, java: true, c: true, h: true,
  cc: true, cpp: true, cxx: true, hpp: true, cs: true, go: true, rs: true,
  php: true, swift: true, kt: true, kts: true, scala: true, sh: true,
  bash: true, zsh: true, fish: true, ps1: true, bat: true, cmd: true,
  sql: true, html: true, htm: true, css: true, xml: true, yaml: true,
  yml: true, toml: true, ini: true, cfg: true, conf: true, vue: true,
  svelte: true, csv: true, tsv: true, log: true, tex: true, r: true,
  lua: true, pl: true, pm: true, dart: true, ex: true, exs: true, erl: true,
}

function startsWithBytes(bytes: Uint8Array, expected: readonly number[], offset = 0): boolean {
  return offset + expected.length <= bytes.length && expected.every((value, index) => bytes[offset + index] === value)
}

/** Detects supported raster images from their bytes, ignoring the supplied filename and MIME type. */
export function detectImageMimeType(bytes: Uint8Array): ImageMimeType | null {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp'
  }
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
      startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return 'image/gif'
  return null
}

export function sanitizeAttachmentName(name: string): string {
  const sanitized = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return sanitized || '附件'
}

function extensionOf(name: string): string {
  const basename = name.split(/[\\/]/).pop() || name
  const dot = basename.lastIndexOf('.')
  return dot > 0 ? basename.slice(dot + 1).toLowerCase() : ''
}

function normalizedMimeType(mimeType: string): string {
  return mimeType.split(';', 1)[0].trim().toLowerCase()
}

function isTextCandidate(name: string, mimeType: string): boolean {
  const mime = normalizedMimeType(mimeType)
  return TEXT_EXTENSIONS[extensionOf(name)] === true || mime.startsWith('text/') ||
    mime === 'application/json' || mime.endsWith('+json') || mime === 'application/xml' ||
    mime.endsWith('+xml') || mime === 'application/javascript' || mime === 'application/x-javascript'
}

function textMimeType(name: string, suppliedMimeType: string): string {
  const supplied = normalizedMimeType(suppliedMimeType)
  if (supplied.startsWith('text/') || supplied === 'application/json' || supplied.endsWith('+json') ||
      supplied === 'application/xml' || supplied.endsWith('+xml') || supplied === 'application/javascript') {
    return supplied
  }
  switch (extensionOf(name)) {
    case 'md':
    case 'markdown':
      return 'text/markdown'
    case 'json':
    case 'jsonl':
      return 'application/json'
    case 'xml':
      return 'application/xml'
    case 'html':
    case 'htm':
      return 'text/html'
    case 'css':
      return 'text/css'
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'text/javascript'
    default:
      return 'text/plain'
  }
}

/** Decodes strict UTF-8 and rejects the control bytes characteristic of binary input. */
export function decodeUtf8Text(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('文本附件不是有效的 UTF-8。')
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text)) {
    throw new Error('文本附件包含二进制控制字符。')
  }
  return text
}

/** Recognizes an SVG document only at the start of the document, not SVG snippets inside source code. */
export function isSvgDocument(text: string): boolean {
  return /^\s*\ufeff?\s*(?:<\?xml[^>]*>\s*)?(?:<!doctype[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(text)
}

/** Creates a data URL with the verified image MIME type rather than trusting File.type. */
export function imageBytesToDataUrl(bytes: Uint8Array, mimeType: ImageMimeType): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return `data:${mimeType};base64,${btoa(chunks.join(''))}`
}

async function validateImageDimensions(file: Blob): Promise<void> {
  if (typeof createImageBitmap !== 'function') return
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('无法解码图像附件。')
  }
  try {
    if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
      throw new Error(`图像超过 ${MAX_IMAGE_PIXELS.toLocaleString()} 像素上限。`)
    }
  } finally {
    bitmap.close()
  }
}

interface PdfTextItemLike {
  str?: string
  hasEOL?: boolean
  type?: string
}

/** Converts positioned PDF text items into bounded, readable lines. */
export function pdfTextItemsToString(items: PdfTextItemLike[], maxCharacters = MAX_EXTRACTED_CHARACTERS): string {
  let output = ''
  for (const item of items) {
    if (typeof item.str !== 'string') continue
    if (item.str) {
      const separator = output && !/\s$/.test(output) && !/^\s/.test(item.str) ? ' ' : ''
      output += separator + item.str
    }
    if (item.hasEOL && !output.endsWith('\n')) output += '\n'
    if (output.length > maxCharacters) {
      throw new Error(`PDF 文本超过 ${MAX_EXTRACTED_CHARACTERS.toLocaleString()} 字符的提取上限。`)
    }
  }
  return output.trim()
}

/** Extracts text locally with pdf.js; scanned/image-only PDFs are rejected. */
export async function extractPdfText(bytes: Uint8Array, maxCharacters = MAX_EXTRACTED_CHARACTERS): Promise<string> {
  const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  GlobalWorkerOptions.workerSrc = workerUrl

  const loadingTask = getDocument({
    data: bytes,
    disableAutoFetch: true,
    disableStream: true,
    useWorkerFetch: false,
    useWasm: false,
    isOffscreenCanvasSupported: false,
  })
  try {
    const pdf = await loadingTask.promise
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(`PDF 共 ${pdf.numPages} 页，超过 ${MAX_PDF_PAGES} 页上限。`)
    }
    const pages: string[] = []
    let characterCount = 0
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber)
      try {
        const content = await page.getTextContent()
        const remaining = maxCharacters - characterCount - (pages.length ? 2 : 0)
        const text = pdfTextItemsToString(content.items, remaining)
        if (text) {
          pages.push(text)
          characterCount += text.length + (pages.length > 1 ? 2 : 0)
        }
      } finally {
        page.cleanup()
      }
    }
    const text = pages.join('\n\n').trim()
    if (!text) throw new Error('PDF 没有可提取的文本；不支持扫描版或纯图像 PDF。')
    return text
  } finally {
    await loadingTask.destroy()
  }
}

function zipRange(view: DataView, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset + length > view.byteLength) {
    throw new Error('DOCX ZIP 元数据无效或已截断。')
  }
}

/**
 * Reads central-directory sizes before asking JSZip to inflate anything.
 * ZIP64 is rejected explicitly because these attachments are already far below its limits.
 */
export function inspectDocxArchive(bytes: Uint8Array): DocxArchiveMetadata {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const minimumEnd = Math.max(0, view.byteLength - 22 - 65_535)
  let end = -1
  for (let offset = view.byteLength - 22; offset >= minimumEnd; offset--) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue
    const commentLength = view.getUint16(offset + 20, true)
    if (offset + 22 + commentLength === view.byteLength) {
      end = offset
      break
    }
  }
  if (end < 0) throw new Error('无效的 DOCX：未找到 ZIP 结束记录。')
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0 ||
      view.getUint16(end + 8, true) !== view.getUint16(end + 10, true)) {
    throw new Error('无效的 DOCX：不支持多磁盘 ZIP 压缩包。')
  }

  const entryCount = view.getUint16(end + 10, true)
  const centralSize = view.getUint32(end + 12, true)
  const centralOffset = view.getUint32(end + 16, true)
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 DOCX 压缩包。')
  }
  if (entryCount > MAX_DOCX_ENTRIES) {
    throw new Error(`DOCX 包含过多 ZIP 条目；上限为 ${MAX_DOCX_ENTRIES}。`)
  }
  zipRange(view, centralOffset, centralSize)
  if (centralOffset + centralSize > end) throw new Error('DOCX ZIP 中央目录无效。')

  const entries: DocxEntryMetadata[] = []
  const names = new Set<string>()
  let document: DocxEntryMetadata | undefined
  let totalUncompressedSize = 0
  let offset = centralOffset
  const nameDecoder = new TextDecoder('utf-8')

  for (let index = 0; index < entryCount; index++) {
    zipRange(view, offset, 46)
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('DOCX ZIP 中央目录条目无效。')
    }
    const flags = view.getUint16(offset + 8, true)
    const compression = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const uncompressedSize = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new Error('不支持 ZIP64 DOCX 条目。')
    }
    if (flags & 1) throw new Error('不支持加密的 DOCX ZIP 条目。')
    if (compression !== 0 && compression !== 8) {
      throw new Error(`DOCX 使用了不支持的 ZIP 压缩方法 ${compression}。`)
    }
    zipRange(view, offset + 46, nameLength + extraLength + commentLength)
    const name = nameDecoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    if (names.has(name)) throw new Error(`DOCX 包含重复的 ZIP 条目：${name}`)
    names.add(name)

    totalUncompressedSize += uncompressedSize
    if (totalUncompressedSize > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new Error(`DOCX 解压后内容超过 ${MAX_DOCX_UNCOMPRESSED_BYTES / 1024 / 1024} MiB 上限。`)
    }
    if (uncompressedSize > 0 && (compressedSize === 0 || uncompressedSize / compressedSize > MAX_DOCX_COMPRESSION_RATIO)) {
      throw new Error(`DOCX ZIP 条目超过 ${MAX_DOCX_COMPRESSION_RATIO}:1 压缩率上限：${name}`)
    }

    const metadata = { name, compressedSize, uncompressedSize }
    entries.push(metadata)
    if (name === DOCX_DOCUMENT_ENTRY) document = metadata
    offset += 46 + nameLength + extraLength + commentLength
  }

  if (!document) throw new Error('不支持的 ZIP 附件：未找到 word/document.xml（不是 DOCX 文档）。')
  return { entries, document, totalUncompressedSize }
}

function paragraphText(paragraph: Element): string {
  let output = ''
  const stack: Node[] = []
  for (let index = paragraph.childNodes.length - 1; index >= 0; index--) stack.push(paragraph.childNodes[index])
  while (stack.length) {
    const node = stack.pop()!
    if (node.nodeType !== 1) continue
    const element = node as Element
    const isWordElement = element.namespaceURI === WORD_PROCESSING_ML
    if (isWordElement && element !== paragraph && element.localName === 'p') continue
    if (isWordElement && element.localName === 't') output += element.textContent || ''
    else if (isWordElement && element.localName === 'tab') output += '\t'
    else if (isWordElement && (element.localName === 'br' || element.localName === 'cr')) output += '\n'
    for (let index = element.childNodes.length - 1; index >= 0; index--) stack.push(element.childNodes[index])
  }
  return output
}

/** Reads Word paragraphs by namespace, including tabs and manual line breaks. */
export function wordDocumentToText(document: XMLDocument, maxCharacters = MAX_EXTRACTED_CHARACTERS): string {
  const root = document.documentElement
  if (!root || root.namespaceURI !== WORD_PROCESSING_ML || root.localName !== 'document') {
    throw new Error('无效的 DOCX：word/document.xml 不是 WordprocessingML 文档。')
  }
  const paragraphs = document.getElementsByTagNameNS(WORD_PROCESSING_ML, 'p')
  const output: string[] = []
  let characterCount = 0
  for (let index = 0; index < paragraphs.length; index++) {
    const text = paragraphText(paragraphs[index])
    if (!text.trim()) continue
    characterCount += text.length + (output.length ? 2 : 0)
    if (characterCount > maxCharacters) {
      throw new Error(`DOCX 文本超过 ${MAX_EXTRACTED_CHARACTERS.toLocaleString()} 字符的提取上限。`)
    }
    output.push(text)
  }
  const text = output.join('\n\n').trim()
  if (!text) throw new Error('DOCX 没有可提取的文本。')
  return text
}

export function wordDocumentXmlToText(xml: string, maxCharacters = MAX_EXTRACTED_CHARACTERS): string {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (document.documentElement?.localName === 'parsererror' || document.getElementsByTagName('parsererror').length) {
    throw new Error('无效的 DOCX：word/document.xml 不是格式正确的 XML。')
  }
  return wordDocumentToText(document, maxCharacters)
}

async function extractDocxText(bytes: Uint8Array, maxCharacters: number): Promise<string> {
  inspectDocxArchive(bytes)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes, { createFolders: false })
  } catch {
    throw new Error('DOCX ZIP 压缩包无效或已损坏。')
  }
  const entry = zip.file(DOCX_DOCUMENT_ENTRY)
  if (!entry) throw new Error('无效的 DOCX：未找到 word/document.xml。')
  let xml: string
  try {
    xml = await entry.async('string')
  } catch {
    throw new Error('无法安全解压 DOCX 的 word/document.xml。')
  }
  return wordDocumentXmlToText(xml, maxCharacters)
}

async function readOne(file: File, maxCharacters: number): Promise<Attachment> {
  const name = sanitizeAttachmentName(file.name)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const base = { id: crypto.randomUUID(), name, size: file.size }

  try {
    const imageMimeType = detectImageMimeType(bytes)
    if (imageMimeType) {
      await validateImageDimensions(file)
      return { ...base, kind: 'image', mimeType: imageMimeType, dataUrl: imageBytesToDataUrl(bytes, imageMimeType) }
    }

    if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
      return { ...base, kind: 'text', mimeType: 'application/pdf', text: await extractPdfText(bytes, maxCharacters) }
    }

    if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
        startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
        startsWithBytes(bytes, [0x50, 0x4b, 0x07, 0x08])) {
      return { ...base, kind: 'text', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', text: await extractDocxText(bytes, maxCharacters) }
    }

    const extension = extensionOf(name)
    const mime = normalizedMimeType(file.type)
    if (extension === 'doc' || startsWithBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
      throw new Error('不支持旧版 .doc 文件；请将文档转换为 .docx 或 PDF。')
    }
    if (extension === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      throw new Error('无效的 DOCX：应为基于 ZIP 的 Word 文档。')
    }
    if (extension === 'pdf' || mime === 'application/pdf') throw new Error('无效的 PDF：未找到 PDF 文件头。')
    if (extension === 'svg' || mime === 'image/svg+xml') throw new Error('不支持 SVG 附件。')
    if (!isTextCandidate(name, file.type)) {
      throw new Error('不支持的附件类型。请使用 PNG、JPEG、WebP、GIF、PDF、DOCX 或 UTF-8 文本/代码。')
    }

    const text = decodeUtf8Text(bytes)
    if (isSvgDocument(text)) throw new Error('不支持 SVG 附件。')
    if (!text.trim()) throw new Error('文本附件为空或仅包含空白字符。')
    if (text.length > maxCharacters) {
      throw new Error(`提取的文本超过 ${MAX_EXTRACTED_CHARACTERS.toLocaleString()} 字符的总上限。`)
    }
    return { ...base, kind: 'text', mimeType: textMimeType(name, file.type), text }
  } catch (error) {
    const message = error instanceof Error ? error.message : '无法读取附件。'
    throw new Error(`${name}：${message}`)
  }
}

/** Reads and validates attachments sequentially so aggregate text and memory limits are enforced. */
export async function readAttachments(files: File[] | FileList): Promise<Attachment[]> {
  const input = Array.from(files)
  if (input.length > MAX_ATTACHMENT_FILES) {
    throw new Error(`附件过多：最多选择 ${MAX_ATTACHMENT_FILES} 个文件。`)
  }
  let totalBytes = 0
  for (const file of input) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`${sanitizeAttachmentName(file.name)}：文件超过 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MiB 上限。`)
    }
    totalBytes += file.size
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error(`附件总大小超过 ${MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024} MiB 上限。`)
    }
  }

  const attachments: Attachment[] = []
  let extractedCharacters = 0
  for (const file of input) {
    const attachment = await readOne(file, MAX_EXTRACTED_CHARACTERS - extractedCharacters)
    if (attachment.kind === 'text') extractedCharacters += attachment.text.length
    attachments.push(attachment)
  }
  return attachments
}
