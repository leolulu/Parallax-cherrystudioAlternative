import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import {
  decodeUtf8Text,
  detectImageMimeType,
  inspectDocxArchive,
  isSvgDocument,
  pdfTextItemsToString,
  readAttachments,
  sanitizeAttachmentName,
  wordDocumentXmlToText,
} from './attachments'

const encoder = new TextEncoder()

describe('attachment type detection', () => {
  it.each([
    ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ['image/jpeg', [0xff, 0xd8, 0xff, 0xe0]],
    ['image/webp', [0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]],
    ['image/gif', [...encoder.encode('GIF89a')]],
  ] as const)('detects %s from magic bytes', (expected, values) => {
    expect(detectImageMimeType(new Uint8Array(values))).toBe(expected)
  })

  it('does not trust an image extension or MIME type', () => {
    expect(detectImageMimeType(encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(detectImageMimeType(new Uint8Array([0x42, 0x4d, 0, 0]))).toBeNull()
  })

  it('rejects unsupported binary files explicitly', async () => {
    const file = new File([new Uint8Array([0, 1, 2, 3])], 'payload.bin', { type: 'application/octet-stream' })
    await expect(readAttachments([file])).rejects.toThrow('Unsupported attachment type')
  })

  it('rejects legacy OLE Word documents even when renamed', async () => {
    const file = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], 'renamed.txt')
    await expect(readAttachments([file])).rejects.toThrow('Legacy .doc files are not supported')
  })

  it('rejects SVG documents, including SVG renamed as text', async () => {
    const file = new File(['<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'], 'vector.txt')
    await expect(readAttachments([file])).rejects.toThrow('SVG attachments are not supported')
    expect(isSvgDocument('const example = `<svg />`')).toBe(false)
  })
})

describe('text attachments', () => {
  it('decodes UTF-8 without replacing malformed sequences', () => {
    expect(decodeUtf8Text(encoder.encode('Hello, 世界'))).toBe('Hello, 世界')
    expect(() => decodeUtf8Text(new Uint8Array([0xc3, 0x28]))).toThrow('not valid UTF-8')
    expect(() => decodeUtf8Text(new Uint8Array([0x41, 0, 0x42]))).toThrow('binary control characters')
  })

  it('normalizes text MIME types and preserves source contents', async () => {
    const source = 'const answer = 42\n'
    const [attachment] = await readAttachments([new File([source], 'answer.ts')])
    expect(attachment).toMatchObject({
      kind: 'text', name: 'answer.ts', mimeType: 'text/plain', text: source, size: source.length,
    })
  })

  it('strips control characters from filenames and supplies a fallback', async () => {
    const [attachment] = await readAttachments([new File(['contents'], 're\u0000p\nort.txt')])
    expect(attachment.name).toBe('report.txt')
    expect(sanitizeAttachmentName('\u0000\n\u007f')).toBe('attachment')
  })

  it('does not return an empty extraction', async () => {
    await expect(readAttachments([new File([' \n\t'], 'empty.md')])).rejects.toThrow('empty or contains only whitespace')
  })
})

describe('PDF text assembly', () => {
  it('keeps explicit line breaks and enforces output bounds', () => {
    expect(pdfTextItemsToString([
      { str: 'Hello' }, { str: 'world', hasEOL: true }, { str: 'Next', hasEOL: true },
    ])).toBe('Hello world\nNext')
    expect(() => pdfTextItemsToString([{ str: '12345' }], 4)).toThrow('extraction limit')
  })
})

describe('DOCX safety and extraction', () => {
  it('inspects central metadata and finds the Word document', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types/>')
    zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>')
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    const metadata = inspectDocxArchive(bytes)
    expect(metadata.document.name).toBe('word/document.xml')
    expect(metadata.document.uncompressedSize).toBeGreaterThan(0)
    expect(metadata.entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'word/document.xml']))
  })

  it('rejects suspicious compression ratios before inflating the archive', async () => {
    const zip = new JSZip()
    zip.file('word/document.xml', 'x'.repeat(10_000))
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    expect(() => inspectDocxArchive(bytes)).toThrow('compression-ratio limit')
  })

  it('rejects generic ZIP files instead of extracting them as documents', async () => {
    const zip = new JSZip()
    zip.file('hello.txt', 'hello')
    const bytes = await zip.generateAsync({ type: 'uint8array' })
    expect(() => inspectDocxArchive(bytes)).toThrow('not a DOCX document')
  })

  const domIt = typeof DOMParser === 'function' ? it : it.skip
  domIt('extracts namespaced paragraphs, tabs, and manual breaks', () => {
    const xml = `<?xml version="1.0"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world</w:t></w:r></w:p>
          <w:p><w:r><w:t>Second</w:t><w:tab/><w:t>line</w:t><w:br/><w:t>next</w:t></w:r></w:p>
        </w:body>
      </w:document>`
    expect(wordDocumentXmlToText(xml)).toBe('Hello world\n\nSecond\tline\nnext')
  })

  domIt('rejects empty and malformed Word documents', () => {
    const empty = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>'
    expect(() => wordDocumentXmlToText(empty)).toThrow('no extractable text')
    expect(() => wordDocumentXmlToText('<w:document>')).toThrow('not well-formed XML')
  })
})
