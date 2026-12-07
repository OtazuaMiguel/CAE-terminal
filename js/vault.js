// ═════════════════════════════════════════════════════════════════════════════
// Caja fuerte local para las credenciales de Trading 212.
//
// · Las claves NUNCA van al repositorio ni a ningún servidor de CAE: se cifran en este navegador
//   con AES-GCM de 256 bits y una clave derivada de TU frase de paso (PBKDF2-SHA-256, 600 000
//   iteraciones, sal aleatoria). En localStorage solo queda el texto cifrado.
// · Descifradas, viven solo en memoria mientras la pestaña está abierta (al recargar hay que
//   desbloquear de nuevo).
// · Límite honesto: cualquier código que se ejecute en esta página (una extensión maliciosa,
//   un XSS) podría leer las claves mientras están desbloqueadas. Por eso la opción MÁS segura es
//   guardar las claves como secretos del Cloudflare Worker (ver README) y aquí solo un token.
// ═════════════════════════════════════════════════════════════════════════════
const KEY = 'cae-t212-vault-v1';
const ITER = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function store() { return globalThis.localStorage; }

async function deriveKey(passphrase, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export function vaultExists() { return !!store().getItem(KEY); }
export function vaultClear() { store().removeItem(KEY); }

export async function vaultSave(obj, passphrase) {
  if (!passphrase || passphrase.length < 10) throw new Error('La frase de paso debe tener al menos 10 caracteres.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITER);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  store().setItem(KEY, JSON.stringify({ v: 1, iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct), saved: Date.now() }));
}

export async function vaultOpen(passphrase) {
  const raw = store().getItem(KEY);
  if (!raw) throw new Error('No hay credenciales guardadas en este navegador.');
  const box = JSON.parse(raw);
  const key = await deriveKey(passphrase, unb64(box.salt), box.iter);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
    return JSON.parse(dec.decode(pt));
  } catch {
    throw new Error('Frase de paso incorrecta (o datos dañados).');
  }
}
