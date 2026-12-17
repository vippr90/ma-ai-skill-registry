const SAFE_KEY = /^[a-zA-Z0-9._/-]+$/;

/** Thin adapter for the Cloudflare R2 bucket API; no SDK or runtime dependency. */
export class R2SkillStorage {
  constructor(bucket, { prefix = "ma-skill-registry" } = {}) {
    if (!bucket || typeof bucket.get !== "function" || typeof bucket.put !== "function" ||
        typeof bucket.list !== "function" || typeof bucket.delete !== "function") {
      throw new TypeError("A Cloudflare R2 bucket binding is required");
    }
    this.bucket = bucket;
    this.prefix = prefix.replace(/^\\/+|\\/+$/g, "");
  }
  #key(key) {
    const normalized = String(key).replace(/^\\/+/, "");
    if (!normalized || !SAFE_KEY.test(normalized) || normalized.split("/").some(p => p === "." || p === "..")) {
      throw new TypeError("Invalid object key");
    }
    return this.prefix ? this.prefix + "/" + normalized : normalized;
  }
  async get(key) {
    const object = await this.bucket.get(this.#key(key));
    if (!object) return null;
    return new Uint8Array(await object.arrayBuffer());
  }
  async put(key, value, metadata = {}) {
    const body = value instanceof Uint8Array ? value : new TextEncoder().encode(String(value));
    await this.bucket.put(this.#key(key), body, { customMetadata: metadata });
  }
  async list(prefix) {
    const wanted = this.#key(prefix);
    const keys = [];
    let cursor;
    do {
      const page = await this.bucket.list({ prefix: wanted, cursor, limit: 1000 });
      for (const item of page.objects ?? []) keys.push(item.key.slice(this.prefix ? this.prefix.length + 1 : 0));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys.sort();
  }
  async delete(key) { await this.bucket.delete(this.#key(key)); }
  async deletePrefix(prefix) {
    const keys = await this.list(prefix);
    const full = keys.map(key => this.#key(key));
    for (let i = 0; i < full.length; i += 1000) await this.bucket.delete(full.slice(i, i + 1000));
    return full.length;
  }
}
