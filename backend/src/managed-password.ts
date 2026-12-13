import crypto from 'node:crypto';
import { requireThat } from './core';

function encryptionKey() {
  const key = process.env.MANAGED_PASSWORD_KEY;
  requireThat(key && /^[a-f0-9]{64}$/i.test(key), 503, 'Managed passwords are unavailable. Configure MANAGED_PASSWORD_KEY on the server.');
  return Buffer.from(key, 'hex');
}

export function encryptPassword(password: string, email: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(email));
  const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('hex')).join(':');
}

export function decryptPassword(encrypted: string, email: string) {
  const [iv, tag, ciphertext] = encrypted.split(':').map(part => Buffer.from(part, 'hex'));
  const cipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(email));
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8');
}

export function verifyManagedPassword(password: string, encrypted: string, email: string) {
  const digest = (value: string) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(password), digest(decryptPassword(encrypted, email)));
}
