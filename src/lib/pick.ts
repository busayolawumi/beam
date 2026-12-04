import { MAX_FILES } from "./protocol";

export type PickedFile = { file: File; path: string };

const SYSTEM_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

export class TooManyFilesError extends Error {}

export function fromFileList(list: FileList | File[]): PickedFile[] {
  const picked = Array.from(list, (file) => ({ file, path: file.webkitRelativePath || file.name })).filter(
    ({ file }) => !SYSTEM_FILES.has(file.name),
  );
  if (picked.length > MAX_FILES) throw new TooManyFilesError();
  return picked;
}

export async function fromDataTransfer(transfer: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(transfer.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry())
    .filter((entry): entry is FileSystemEntry => entry !== null);
  const files = Array.from(transfer.files);

  if (entries.length === 0) return fromFileList(files);
  const picked: PickedFile[] = [];
  for (const entry of entries) await walk(entry, "", picked);
  return picked;
}

async function walk(entry: FileSystemEntry, prefix: string, picked: PickedFile[]) {
  if (entry.isFile) {
    if (SYSTEM_FILES.has(entry.name)) return;
    if (picked.length >= MAX_FILES) throw new TooManyFilesError();
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    picked.push({ file, path: `${prefix}${entry.name}` });
    return;
  }
  if (!entry.isDirectory) return;

  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return;
    for (const child of batch) await walk(child, `${prefix}${entry.name}/`, picked);
  }
}

export function titleFor(picked: PickedFile[]): string {
  if (picked.length === 1) return picked[0].file.name;
  const folder = picked[0].path.split("/")[0];
  const sameFolder = picked.every((item) => item.path.includes("/") && item.path.split("/")[0] === folder);
  return sameFolder ? folder : `${picked.length} files`;
}
