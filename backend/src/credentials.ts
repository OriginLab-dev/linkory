import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const parameters = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const dummySalt = randomBytes(16);
let running = 0;

export class PasswordCapacityError extends Error {}

function derive(password: string, salt: Buffer) {
  if (running >= 4) throw new PasswordCapacityError();
  running += 1;
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, parameters, (error, key) => {
      running -= 1;
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt-v1:${salt.toString("hex")}:${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored?: string) {
  const match = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(stored ?? "");
  const salt = match ? Buffer.from(match[1]!, "hex") : dummySalt;
  const key = await derive(password, salt);
  return match !== null && timingSafeEqual(key, Buffer.from(match[2]!, "hex"));
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
