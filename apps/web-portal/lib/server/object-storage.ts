// V106 (Section 156): WP-3 phase 2a of the ESA-preparation program: the
// object-storage seam. File bytes (CAD drawings today, BIM models in phase 2b)
// move behind an ObjectStorage interface so the storage backend becomes a
// one-file switch: SupabaseStorageAdapter (the current Supabase Storage
// bucket, behavior identical to the inline route code it replaces) or
// LocalFileStorageAdapter (private-by-default files on a volume; no public
// URL exists, reads stream through the authorized /api/files route in phase
// 2b - which closes the public-bucket finding from the readiness report).
// Records keep internal storage paths; provider public URLs are a
// transitional 2a compatibility surface and disappear in 2b.
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";

export interface StoredObject {
  /** Object key inside the bucket (full path, prefix included). */
  name: string;
  sizeBytes?: number;
  updatedAt?: string;
}

export interface ObjectStorage {
  readonly kind: "supabase" | "local";
  /** Idempotently makes the backing store ready (Supabase: ensures the bucket exists). */
  ensure(): Promise<void>;
  /** Stores bytes under an internal storage path; throws a user-facing error message on failure. */
  put(storagePath: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<void>;
  /** Reads bytes back, or null when the object does not exist (phase 2b: the /api/files route). */
  get(storagePath: string): Promise<Uint8Array<ArrayBuffer> | null>;
  /** Removes the object; a missing object is not an error. */
  delete(storagePath: string): Promise<void>;
  /** Lists the objects under a prefix (keys returned in full, prefix included). */
  list(prefix: string): Promise<StoredObject[]>;
  /** Transitional 2a compatibility: the direct read URL (Supabase only; local storage is private-by-default). */
  publicUrl(storagePath: string): string;
}

class SupabaseStorageAdapter implements ObjectStorage {
  readonly kind = "supabase" as const;
  constructor(private readonly url: string, private readonly key: string, private readonly bucket: string, private readonly fileSizeLimit: number) {}
  async ensure() {
    // V86 (Section 136): bucket creation goes through the documented Storage API
    // /storage/v1/bucket: check first, create when missing, tolerate an
    // already-existing bucket, and give a clear hint when the configured key
    // may not create buckets.
    const headers = { apikey: this.key, Authorization: `Bearer ${this.key}` };
    const existing = await fetch(`${this.url}/storage/v1/bucket/${this.bucket}`, { headers });
    if (existing.ok) return;
    const created = await fetch(`${this.url}/storage/v1/bucket`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ id: this.bucket, name: this.bucket, public: true, file_size_limit: this.fileSizeLimit }),
    });
    if (created.ok) return;
    const detail = await created.text().catch(() => "");
    if (/already exists|duplicate/i.test(detail)) return;
    if (created.status === 401 || created.status === 403) {
      throw new Error(`The Supabase key configured on the server may not create the ${this.bucket} bucket (HTTP ${created.status}). Set SUPABASE_SERVICE_ROLE_KEY in the hosting environment. ${detail.slice(0, 120)}`);
    }
    throw new Error(`Could not create the ${this.bucket} bucket (HTTP ${created.status}). ${detail.slice(0, 200)}`);
  }
  async put(storagePath: string, bytes: Uint8Array<ArrayBuffer>, contentType: string) {
    const upload = await fetch(`${this.url}/storage/v1/object/${this.bucket}/${storagePath}`, {
      method: "POST",
      headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, "Content-Type": contentType, "x-upsert": "false" },
      body: bytes,
    });
    if (!upload.ok) {
      const detail = await upload.text().catch(() => "");
      throw new Error(`The upload to storage failed (HTTP ${upload.status}). ${detail.slice(0, 200)}`);
    }
  }
  async get(storagePath: string) {
    const response = await fetch(`${this.url}/storage/v1/object/${this.bucket}/${storagePath}`, { headers: { apikey: this.key, Authorization: `Bearer ${this.key}` } });
    if (!response.ok) return null;
    return new Uint8Array(await response.arrayBuffer());
  }
  async delete(storagePath: string) {
    await fetch(`${this.url}/storage/v1/object/${this.bucket}/${storagePath}`, { method: "DELETE", headers: { apikey: this.key, Authorization: `Bearer ${this.key}` } });
  }
  async list(prefix: string) {
    // V143 (Section 192): bucket listing for the BIM model catalogue.
    const response = await fetch(`${this.url}/storage/v1/object/list/${this.bucket}`, {
      method: "POST",
      headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: "name", order: "asc" } }),
    });
    if (!response.ok) return [];
    const entries = await response.json();
    if (!Array.isArray(entries)) return [];
    return entries
      .filter((entry): entry is { name: string; updated_at?: string; metadata?: { size?: number } } => !!entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string")
      .map((entry) => ({
        name: entry.name.startsWith(prefix) ? entry.name : `${prefix}${entry.name}`,
        sizeBytes: typeof entry.metadata?.size === "number" ? entry.metadata.size : undefined,
        updatedAt: typeof entry.updated_at === "string" ? entry.updated_at : undefined,
      }));
  }
  publicUrl(storagePath: string) {
    return `${this.url}/storage/v1/object/public/${this.bucket}/${storagePath}`;
  }
}

// Private-by-default: bytes live in .data/files (a Docker volume in WP-4), no public
// URL exists, and reads stream through the authorized /api/files route (phase 2b).
class LocalFileStorageAdapter implements ObjectStorage {
  readonly kind = "local" as const;
  private readonly root = path.join(process.cwd(), ".data", "files");
  private resolve(storagePath: string) {
    const full = path.join(this.root, path.normalize(storagePath));
    if (full !== this.root && !full.startsWith(this.root + path.sep)) throw new Error("Invalid storage path.");
    return full;
  }
  async ensure() { await mkdir(this.root, { recursive: true }); }
  async put(storagePath: string, bytes: Uint8Array<ArrayBuffer>) {
    const file = this.resolve(storagePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: "wx" });
  }
  async get(storagePath: string) {
    try { return new Uint8Array(await readFile(this.resolve(storagePath))); }
    catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return null; throw error; }
  }
  async delete(storagePath: string) {
    try { await unlink(this.resolve(storagePath)); }
    catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  }
  async list(prefix: string) {
    const dir = path.join(this.root, path.normalize(prefix).replace(/^([/\\])+/, ""));
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[]);
    const out: StoredObject[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      const info = await stat(full).catch(() => null);
      out.push({ name: `${prefix}${entry.name}`, sizeBytes: info?.size, updatedAt: info?.mtime.toISOString() });
    }
    return out;
  }
  publicUrl(): string { throw new Error("Local file storage is private-by-default; serve files through the authorized /api/files route (WP-3 phase 2b)."); }
}

export function resolveObjectStorage(): ObjectStorage {
  // V109 (Section 158): CAFM_OBJECT_STORAGE pins the backend explicitly for
  // mixed profiles. In the Docker POC stack SUPABASE_URL points at a bare
  // PostgREST serving the DATA path only - without the pin the resolver
  // below would pick the Supabase Storage adapter and uploads would hit a
  // PostgREST that has no /storage/v1. Set CAFM_OBJECT_STORAGE=local there;
  // on Render the variable stays unset and the auto-detection is unchanged.
  if (process.env.CAFM_OBJECT_STORAGE === "local") return new LocalFileStorageAdapter();
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (url && key) return new SupabaseStorageAdapter(url.replace(/\/+$/, ""), key, "cad-plans", 25 * 1024 * 1024);
  return new LocalFileStorageAdapter();
}

// V143 (Section 192): the BIM model bucket "bim-models" is durable Supabase
// Storage only - unlike cad-plans there is NO local fallback, because the old
// .data/bim disk store was the durability bug (wiped on every deploy). Returns
// null when no Supabase backend is configured so the route can answer a clear
// 503 instead of silently writing to instance disk.
export function resolveBimModelStorage(fileSizeLimitBytes: number): ObjectStorage | null {
  if (process.env.CAFM_OBJECT_STORAGE === "local") return null;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return new SupabaseStorageAdapter(url.replace(/\/+$/, ""), key, "bim-models", fileSizeLimitBytes);
}
