// Node-only helpers for device credentials. The Web bundle must not import this file.
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { PASSWORD_MAX_LENGTH, type Verifier } from './device-auth.ts';

// About 16 MiB and tens of milliseconds per check: cheap for one login, costly for guessing.
const PARAMETERS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
/** No 0/O, 1/l/I: the password is often read off one screen and typed on a phone. */
export const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    // NFC keeps a password typed with different input methods comparable.
    scrypt(password.normalize('NFC'), salt, 32, PARAMETERS, (error, key) => error ? reject(error) : resolve(key));
  });
}

/** The Client publishes only this salted digest; the Server never learns the password from it. */
export async function createVerifier(password: string, salt = randomBytes(16)): Promise<Verifier> {
  return { salt: salt.toString('base64url'), hash: (await derive(password, salt)).toString('base64url') };
}

export async function verifyPassword(password: unknown, verifier: Verifier): Promise<boolean> {
  if (typeof password !== 'string' || !password || password.length > PASSWORD_MAX_LENGTH) return false;
  const expected = Buffer.from(verifier.hash, 'base64url');
  const actual = await derive(password, Buffer.from(verifier.salt, 'base64url'));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** 16 characters from a 55-symbol alphabet: about 92 bits. */
export function randomPassword(length = 16) {
  let value = '';
  for (let i = 0; i < length; i++) value += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return value;
}

/** Proof that a device ID belongs to this installation. */
export const randomSecret = () => randomBytes(32).toString('base64url');
export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');
