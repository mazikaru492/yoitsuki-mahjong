const lifetime = 24 * 60 * 60 * 1000;
const local = new Map();

export function roomStore() {
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) return redisStore;
  if (process.env.BLOB_READ_WRITE_TOKEN) return blobStore;
  if (process.env.VERCEL) throw new Error('Room store is unconfigured');
  return memoryStore;
}

const memoryStore = {
  async read(key) {
    const entry = local.get(key);
    if (!entry || entry.expires < Date.now()) return null;
    return { data: JSON.parse(entry.json), etag: entry.etag };
  },
  async write(key, data, etag) {
    const entry = local.get(key);
    if (entry && entry.expires < Date.now()) local.delete(key);
    if (local.get(key)?.etag !== etag) return false;
    local.set(key, { json: JSON.stringify(data), etag: data.version, expires: Date.now() + lifetime });
    return true;
  },
};

const blobStore = {
  async read(key) {
    const { get } = await import('@vercel/blob');
    const entry = await get(`mahjong/${key}.json`, {
      access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' },
    });
    if (!entry || entry.statusCode !== 200) return null;
    const data = await new Response(entry.stream).json();
    return { data, etag: entry.blob.etag };
  },
  async write(key, data, etag) {
    const { put, BlobPreconditionFailedError } = await import('@vercel/blob');
    try {
      await put(`mahjong/${key}.json`, JSON.stringify(data), {
        access: 'private', contentType: 'application/octet-stream', addRandomSuffix: false, ttlDays: 1,
        allowOverwrite: etag !== undefined, ifMatch: etag,
      });
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError || (etag === undefined && /already exists/i.test(error.message))) return false;
      throw error;
    }
  },
};

async function redis(command) {
  const response = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command), signal: AbortSignal.timeout(6000),
  });
  const { result, error } = await response.json();
  if (!response.ok || error) throw new Error('Room store command failed');
  return result;
}

const redisStore = {
  async read(key) {
    const json = await redis(['GET', `mahjong:${key}`]);
    if (!json) return null;
    const data = JSON.parse(json);
    return { data, etag: data.version };
  },
  async write(key, data, etag) {
    const redisKey = `mahjong:${key}`;
    const json = JSON.stringify(data);
    if (etag === undefined) return (await redis(['SET', redisKey, json, 'NX', 'EX', 86400])) === 'OK';
    const script = 'local x=redis.call("GET",KEYS[1]); if not x or cjson.decode(x).version~=tonumber(ARGV[1]) then return 0 end; redis.call("SET",KEYS[1],ARGV[2],"EX",86400); return 1';
    return (await redis(['EVAL', script, 1, redisKey, etag, json])) === 1;
  },
};
