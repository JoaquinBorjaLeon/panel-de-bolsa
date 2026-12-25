// Cloudflare: el puente (worker.js) y el almacén de los ajustes.
// Los ajustes viven en un único Durable Object, así que si dos dispositivos cambian algo a la vez no se pisan.
// De cada dato gana siempre el cambio más reciente. También lleva la cuenta de los intentos fallidos de entrar.

import { DurableObject } from 'cloudflare:workers';
import { attemptAt, merge } from './worker.js';

export { default } from './worker.js';

const PREFIX = 'dato:';

export class Ajustes extends DurableObject {
  async load() {
    const all = await this.ctx.storage.list({ prefix: PREFIX });
    return Object.fromEntries([...all].map(([key, value]) => [key.slice(PREFIX.length), value]));
  }

  async save(changes) {
    const saved = await this.load(), merged = merge(saved, changes), newer = {};
    for (const key of Object.keys(changes)) if (merged[key] !== saved[key]) newer[PREFIX + key] = merged[key];
    if (Object.keys(newer).length) await this.ctx.storage.put(newer);
    return merged;
  }

  async attempt(ip, right) {
    const { blocked, log } = attemptAt((await this.ctx.storage.get('intentos')) || [], ip, right);
    await this.ctx.storage.put('intentos', log);
    return { blocked };
  }
}
