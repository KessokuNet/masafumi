/**
 * Minecraft Java Edition NBT (Named Binary Tag) parser and serializer.
 *
 * Supports all 12 standard tag types (Byte through Long Array) in Big-Endian
 * format, plus automatic Gzip / Zlib decompression and recompression via the
 * browser's native Compression Streams API.
 */

export type NbtCompression = "none" | "gzip" | "zlib";

export type NbtTagType =
  | "byte"
  | "short"
  | "int"
  | "long"
  | "float"
  | "double"
  | "byteArray"
  | "string"
  | "list"
  | "compound"
  | "intArray"
  | "longArray";

export interface NbtCompoundEntry {
  name: string;
  tag: NbtTag;
}

export type NbtTag =
  | { type: "byte"; value: number }
  | { type: "short"; value: number }
  | { type: "int"; value: number }
  | { type: "long"; value: string } // decimal int64 string for exact 64-bit precision
  | { type: "float"; value: number }
  | { type: "double"; value: number }
  | { type: "byteArray"; value: number[] }
  | { type: "string"; value: string }
  | { type: "list"; elementType: NbtTagType | "end"; value: NbtTag[] }
  | { type: "compound"; value: NbtCompoundEntry[] }
  | { type: "intArray"; value: number[] }
  | { type: "longArray"; value: string[] };

export interface NbtDocument {
  rootName: string;
  root: Extract<NbtTag, { type: "compound" }>;
  compression: NbtCompression;
}

const TAG_ID: Record<NbtTagType | "end", number> = {
  end: 0,
  byte: 1,
  short: 2,
  int: 3,
  long: 4,
  float: 5,
  double: 6,
  byteArray: 7,
  string: 8,
  list: 9,
  compound: 10,
  intArray: 11,
  longArray: 12,
};

const ID_TO_TYPE: Record<number, NbtTagType | "end"> = {
  0: "end",
  1: "byte",
  2: "short",
  3: "int",
  4: "long",
  5: "float",
  6: "double",
  7: "byteArray",
  8: "string",
  9: "list",
  10: "compound",
  11: "intArray",
  12: "longArray",
};

export const NBT_TAG_META: Record<
  NbtTagType,
  { code: string; label: string; colorClass: string }
> = {
  byte: { code: "B", label: "Byte", colorClass: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30" },
  short: { code: "S", label: "Short", colorClass: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30" },
  int: { code: "I", label: "Int", colorClass: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30" },
  long: { code: "L", label: "Long", colorClass: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30" },
  float: { code: "F", label: "Float", colorClass: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30" },
  double: { code: "D", label: "Double", colorClass: "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30" },
  byteArray: { code: "B[]", label: "Byte Array", colorClass: "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30" },
  string: { code: "Aa", label: "String", colorClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30" },
  list: { code: "[]", label: "List", colorClass: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30" },
  compound: { code: "{}", label: "Compound", colorClass: "bg-orange-500/15 text-orange-800 dark:text-orange-300 border-orange-500/30" },
  intArray: { code: "I[]", label: "Int Array", colorClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30" },
  longArray: { code: "L[]", label: "Long Array", colorClass: "bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30" },
};

export function createDefaultTag(type: NbtTagType): NbtTag {
  switch (type) {
    case "byte":
      return { type: "byte", value: 0 };
    case "short":
      return { type: "short", value: 0 };
    case "int":
      return { type: "int", value: 0 };
    case "long":
      return { type: "long", value: "0" };
    case "float":
      return { type: "float", value: 0 };
    case "double":
      return { type: "double", value: 0 };
    case "byteArray":
      return { type: "byteArray", value: [] };
    case "string":
      return { type: "string", value: "" };
    case "list":
      return { type: "list", elementType: "end", value: [] };
    case "compound":
      return { type: "compound", value: [] };
    case "intArray":
      return { type: "intArray", value: [] };
    case "longArray":
      return { type: "longArray", value: [] };
  }
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, "");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function detectCompression(bytes: Uint8Array): NbtCompression {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return "gzip";
  }
  if (
    bytes.length >= 2 &&
    bytes[0] === 0x78 &&
    (bytes[1] === 0x01 || bytes[1] === 0x5e || bytes[1] === 0x9c || bytes[1] === 0xda)
  ) {
    return "zlib";
  }
  return "none";
}

async function runStream(
  bytes: Uint8Array,
  stream: TransformStream<Uint8Array, Uint8Array>,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function decompress(bytes: Uint8Array, compression: NbtCompression): Promise<Uint8Array> {
  if (compression === "none") return bytes;
  const format: CompressionFormat = compression === "gzip" ? "gzip" : "deflate";
  return runStream(bytes, new DecompressionStream(format) as unknown as TransformStream<Uint8Array, Uint8Array>);
}

async function compress(bytes: Uint8Array, compression: NbtCompression): Promise<Uint8Array> {
  if (compression === "none") return bytes;
  const format: CompressionFormat = compression === "gzip" ? "gzip" : "deflate";
  return runStream(bytes, new CompressionStream(format) as unknown as TransformStream<Uint8Array, Uint8Array>);
}

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

class NbtReader {
  private view: DataView;
  private bytes: Uint8Array;
  private offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private ensure(n: number) {
    if (this.offset + n > this.bytes.byteLength) {
      throw new Error("Unexpected end of NBT data");
    }
  }

  readU8(): number {
    this.ensure(1);
    return this.bytes[this.offset++];
  }

  readI8(): number {
    this.ensure(1);
    const v = this.view.getInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readU16(): number {
    this.ensure(2);
    const v = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readI16(): number {
    this.ensure(2);
    const v = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readI32(): number {
    this.ensure(4);
    const v = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readI64(): bigint {
    this.ensure(8);
    const v = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return v;
  }

  readF32(): number {
    this.ensure(4);
    const v = this.view.getFloat32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readF64(): number {
    this.ensure(8);
    const v = this.view.getFloat64(this.offset, false);
    this.offset += 8;
    return v;
  }

  readString(): string {
    const len = this.readU16();
    this.ensure(len);
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return textDecoder.decode(slice);
  }

  readPayload(type: NbtTagType): NbtTag {
    switch (type) {
      case "byte":
        return { type: "byte", value: this.readI8() };
      case "short":
        return { type: "short", value: this.readI16() };
      case "int":
        return { type: "int", value: this.readI32() };
      case "long":
        return { type: "long", value: this.readI64().toString() };
      case "float":
        return { type: "float", value: this.readF32() };
      case "double":
        return { type: "double", value: this.readF64() };
      case "byteArray": {
        const len = this.readI32();
        if (len < 0) throw new Error(`Invalid byteArray length: ${len}`);
        const value: number[] = new Array(len);
        for (let i = 0; i < len; i++) value[i] = this.readI8();
        return { type: "byteArray", value };
      }
      case "string":
        return { type: "string", value: this.readString() };
      case "list": {
        const elemId = this.readU8();
        const elemType = ID_TO_TYPE[elemId];
        if (!elemType) throw new Error(`Unknown NBT list element tag ID: ${elemId}`);
        const len = this.readI32();
        if (len < 0) throw new Error(`Invalid list length: ${len}`);
        const value: NbtTag[] = [];
        for (let i = 0; i < len; i++) {
          if (elemType === "end") break;
          value.push(this.readPayload(elemType));
        }
        return { type: "list", elementType: elemType, value };
      }
      case "compound": {
        const entries: NbtCompoundEntry[] = [];
        for (;;) {
          const id = this.readU8();
          if (id === 0) break;
          const childType = ID_TO_TYPE[id];
          if (!childType || childType === "end") {
            throw new Error(`Unknown NBT tag ID: ${id}`);
          }
          const name = this.readString();
          const tag = this.readPayload(childType);
          entries.push({ name, tag });
        }
        return { type: "compound", value: entries };
      }
      case "intArray": {
        const len = this.readI32();
        if (len < 0) throw new Error(`Invalid intArray length: ${len}`);
        const value: number[] = new Array(len);
        for (let i = 0; i < len; i++) value[i] = this.readI32();
        return { type: "intArray", value };
      }
      case "longArray": {
        const len = this.readI32();
        if (len < 0) throw new Error(`Invalid longArray length: ${len}`);
        const value: string[] = new Array(len);
        for (let i = 0; i < len; i++) value[i] = this.readI64().toString();
        return { type: "longArray", value };
      }
    }
  }
}

class NbtWriter {
  private buf = new Uint8Array(1024);
  private view = new DataView(this.buf.buffer);
  private offset = 0;

  private grow(extra: number) {
    if (this.offset + extra <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength * 2;
    while (nextCap < this.offset + extra) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.offset));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  writeU8(v: number) {
    this.grow(1);
    this.buf[this.offset++] = v & 0xff;
  }

  writeI8(v: number) {
    this.grow(1);
    this.view.setInt8(this.offset, Math.max(-128, Math.min(127, Math.trunc(v || 0))));
    this.offset += 1;
  }

  writeU16(v: number) {
    this.grow(2);
    this.view.setUint16(this.offset, v & 0xffff, false);
    this.offset += 2;
  }

  writeI16(v: number) {
    this.grow(2);
    this.view.setInt16(this.offset, Math.max(-32768, Math.min(32767, Math.trunc(v || 0))), false);
    this.offset += 2;
  }

  writeI32(v: number) {
    this.grow(4);
    this.view.setInt32(
      this.offset,
      Math.max(-2147483648, Math.min(2147483647, Math.trunc(v || 0))),
      false,
    );
    this.offset += 4;
  }

  writeI64(v: string) {
    this.grow(8);
    let big = 0n;
    try {
      big = BigInt(v.trim() || "0");
    } catch {
      big = 0n;
    }
    const min = -(1n << 63n);
    const max = (1n << 63n) - 1n;
    if (big < min) big = min;
    if (big > max) big = max;
    this.view.setBigInt64(this.offset, big, false);
    this.offset += 8;
  }

  writeF32(v: number) {
    this.grow(4);
    this.view.setFloat32(this.offset, Number.isFinite(v) ? v : 0, false);
    this.offset += 4;
  }

  writeF64(v: number) {
    this.grow(8);
    this.view.setFloat64(this.offset, Number.isFinite(v) ? v : 0, false);
    this.offset += 8;
  }

  writeString(s: string) {
    const encoded = textEncoder.encode(s);
    if (encoded.byteLength > 65535) {
      throw new Error("NBT string exceeds 65535 UTF-8 bytes");
    }
    this.writeU16(encoded.byteLength);
    this.grow(encoded.byteLength);
    this.buf.set(encoded, this.offset);
    this.offset += encoded.byteLength;
  }

  writePayload(tag: NbtTag) {
    switch (tag.type) {
      case "byte":
        this.writeI8(tag.value);
        break;
      case "short":
        this.writeI16(tag.value);
        break;
      case "int":
        this.writeI32(tag.value);
        break;
      case "long":
        this.writeI64(tag.value);
        break;
      case "float":
        this.writeF32(tag.value);
        break;
      case "double":
        this.writeF64(tag.value);
        break;
      case "byteArray":
        this.writeI32(tag.value.length);
        for (const v of tag.value) this.writeI8(v);
        break;
      case "string":
        this.writeString(tag.value);
        break;
      case "list": {
        const elemType = tag.value.length > 0 ? tag.value[0].type : tag.elementType;
        this.writeU8(TAG_ID[elemType]);
        this.writeI32(tag.value.length);
        for (const item of tag.value) {
          this.writePayload(item);
        }
        break;
      }
      case "compound":
        for (const entry of tag.value) {
          this.writeU8(TAG_ID[entry.tag.type]);
          this.writeString(entry.name);
          this.writePayload(entry.tag);
        }
        this.writeU8(0); // TAG_End
        break;
      case "intArray":
        this.writeI32(tag.value.length);
        for (const v of tag.value) this.writeI32(v);
        break;
      case "longArray":
        this.writeI32(tag.value.length);
        for (const v of tag.value) this.writeI64(v);
        break;
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.offset);
  }
}

export function parseNbtRaw(raw: Uint8Array, compression: NbtCompression = "none"): NbtDocument {
  const reader = new NbtReader(raw);
  const rootId = reader.readU8();
  if (rootId !== TAG_ID.compound) {
    throw new Error(`Expected root TAG_Compound (10), got tag ID ${rootId}`);
  }
  const rootName = reader.readString();
  const root = reader.readPayload("compound") as Extract<NbtTag, { type: "compound" }>;
  return { rootName, root, compression };
}

export function serializeNbtRaw(doc: NbtDocument): Uint8Array {
  const writer = new NbtWriter();
  writer.writeU8(TAG_ID.compound);
  writer.writeString(doc.rootName);
  writer.writePayload(doc.root);
  return writer.toUint8Array();
}

export async function parseNbt(bytes: Uint8Array): Promise<NbtDocument> {
  const compression = detectCompression(bytes);
  const raw = await decompress(bytes, compression);
  return parseNbtRaw(raw, compression);
}

export async function serializeNbt(doc: NbtDocument): Promise<Uint8Array> {
  const raw = serializeNbtRaw(doc);
  return compress(raw, doc.compression);
}

/** Authentic mock level.dat (uncompressed NBT) for frontend-only mock mode. */
export function createMockLevelDatBase64(): string {
  const doc: NbtDocument = {
    rootName: "",
    compression: "none",
    root: {
      type: "compound",
      value: [
        {
          name: "Data",
          tag: {
            type: "compound",
            value: [
              { name: "allowCommands", tag: { type: "byte", value: 1 } },
              { name: "LevelName", tag: { type: "string", value: "world" } },
              { name: "GameType", tag: { type: "int", value: 0 } },
              { name: "Difficulty", tag: { type: "byte", value: 2 } },
              { name: "DifficultyLocked", tag: { type: "byte", value: 0 } },
              { name: "hardcore", tag: { type: "byte", value: 0 } },
              { name: "DayTime", tag: { type: "long", value: "6000" } },
              { name: "Time", tag: { type: "long", value: "148200" } },
              { name: "SpawnX", tag: { type: "int", value: 0 } },
              { name: "SpawnY", tag: { type: "int", value: 64 } },
              { name: "SpawnZ", tag: { type: "int", value: 0 } },
              { name: "SpawnAngle", tag: { type: "float", value: 0 } },
              { name: "BorderSize", tag: { type: "double", value: 59999968 } },
              {
                name: "Version",
                tag: {
                  type: "compound",
                  value: [
                    { name: "Id", tag: { type: "int", value: 4189 } },
                    { name: "Name", tag: { type: "string", value: "1.21.4" } },
                    { name: "Snapshot", tag: { type: "byte", value: 0 } },
                  ],
                },
              },
              {
                name: "GameRules",
                tag: {
                  type: "compound",
                  value: [
                    { name: "keepInventory", tag: { type: "string", value: "false" } },
                    { name: "doDaylightCycle", tag: { type: "string", value: "true" } },
                    { name: "mobGriefing", tag: { type: "string", value: "true" } },
                  ],
                },
              },
              {
                name: "DataPacks",
                tag: {
                  type: "compound",
                  value: [
                    {
                      name: "Enabled",
                      tag: {
                        type: "list",
                        elementType: "string",
                        value: [{ type: "string", value: "vanilla" }],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };
  return bytesToBase64(serializeNbtRaw(doc));
}

/** Authentic mock 255.dat matching the user's NBT editor sketch. */
export function createMockPlayerDatBase64(): string {
  const doc: NbtDocument = {
    rootName: "",
    compression: "none",
    root: {
      type: "compound",
      value: [
        {
          name: "Data",
          tag: {
            type: "compound",
            value: [
              { name: "allowCommands", tag: { type: "byte", value: 1 } },
              { name: "playerGameType", tag: { type: "int", value: 0 } },
              { name: "Health", tag: { type: "float", value: 20 } },
              { name: "foodLevel", tag: { type: "int", value: 20 } },
              { name: "XpLevel", tag: { type: "int", value: 12 } },
              { name: "Dimension", tag: { type: "string", value: "minecraft:overworld" } },
              {
                name: "Pos",
                tag: {
                  type: "list",
                  elementType: "double",
                  value: [
                    { type: "double", value: 12.5 },
                    { type: "double", value: 64.0 },
                    { type: "double", value: -8.25 },
                  ],
                },
              },
              { name: "UUID", tag: { type: "intArray", value: [1048576, -2097152, 4194304, 8388608] } },
            ],
          },
        },
      ],
    },
  };
  return bytesToBase64(serializeNbtRaw(doc));
}
