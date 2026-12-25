// npm run clave
// Crea una contraseña larga para la web. Va en el secreto CLAVE de Cloudflare.

import { randomBytes } from 'node:crypto';

// 32 caracteres sin los que se confunden al leerlos (l, o, 0, 1): cada uno sale con la misma probabilidad.
// 20 caracteres en grupos de 5: fácil de escribir en el móvil e imposible de adivinar
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const password = [...randomBytes(20)].map((b, i) => (i && i % 5 === 0 ? '-' : '') + ALPHABET[b % ALPHABET.length]).join('');

console.log(`\n  Contraseña para el secreto CLAVE:\n\n  ${password}\n\n  Guárdala en tu gestor de contraseñas: la web no puede recuperarla.\n`);
