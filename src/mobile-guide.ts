import guide from "./mobile-guide.json" with { type: "json" };

export const reservedGuidePaths = new Set([guide.path, guide.legacy.path]);

export async function containsUserFiles<T extends { path: string }>(
  files: T[],
  read: (file: T) => Promise<string>,
): Promise<boolean> {
  if (!files.length) return false;
  if (files.length !== 1 || !reservedGuidePaths.has(files[0].path)) return true;
  const expected = files[0].path === guide.path ? guide.text : guide.legacy.text;
  return await read(files[0]) !== expected;
}
