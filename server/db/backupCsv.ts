import fs from 'fs';
import path from 'path';

export function assertPathInsideRoot(rootDir: string, targetPath: string): string {
  const root = path.resolve(rootDir);
  const resolved = path.resolve(targetPath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Unsafe path outside boundary ${root} rejected: ${resolved}`);
  }
  return resolved;
}

export function safeResolveUnder(rootDir: string, ...segments: string[]): string {
  const root = path.resolve(rootDir);
  for (const seg of segments) {
    if (!seg || seg.includes('\0') || seg.includes('..')) {
      throw new Error(`Invalid path segment: ${seg}`);
    }
  }
  return assertPathInsideRoot(root, path.resolve(root, ...segments));
}

export function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined || (typeof val === 'number' && Number.isNaN(val))) {
    return '';
  }
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function serializeCsvTable(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  withUtf8Bom = false
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  const body = `${lines.join('\n')}\n`;
  return withUtf8Bom ? `\uFEFF${body}` : body;
}

export function writeTextFileAtomic(rootDir: string, targetPath: string, content: string): string {
  const safePath = assertPathInsideRoot(rootDir, targetPath);
  const dir = path.dirname(safePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${safePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, safePath);
  return safePath;
}

export function writeBinaryFileAtomic(rootDir: string, targetPath: string, content: Buffer): string {
  const safePath = assertPathInsideRoot(rootDir, targetPath);
  const dir = path.dirname(safePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${safePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, safePath);
  return safePath;
}

export function writeCsvBackup(
  rootDir: string,
  targetPath: string,
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  withUtf8Bom = false
): string {
  const csv = serializeCsvTable(headers, rows, withUtf8Bom);
  return writeTextFileAtomic(rootDir, targetPath, csv);
}
