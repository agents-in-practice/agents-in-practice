import { extname } from "node:path";
export const screenshotDigest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
export const RASTER_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
export const isRasterImage = (file: string) => RASTER_IMAGE_EXTS.has(extname(file).toLowerCase());
