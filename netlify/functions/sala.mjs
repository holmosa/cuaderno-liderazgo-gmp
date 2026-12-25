// Sala del cuaderno: guarda nombres, tableros sin nombre y miradas sin firma.
import { getStore } from '@netlify/blobs';
import { createHash } from 'node:crypto';

const SALA = 'cimientos';
const PANEL = '20613c6dfd166121e65900dff9715808ebee87336bcdd9acecc074d109f0d5cc';
const MIN_GRUPO = 6;
const MIN_MIRADAS = 3;
const MAX_GENTE = 20;
const TOPES = [9, 9, 12, 6, 4, 4, 4, 4]; // cuatro columnas, tres de tensión y cómo resuelve

const hash = (s) => createHash('sha256').update(s).digest('hex');
const entero = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;
const responder = (datos, estado = 200) =>
  new Response(JSON.stringify(datos), {
    status: estado,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
const error = (codigo, estado = 400) => responder({ error: codigo }, estado);
const igualar = (n) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export default async (pedido) => {
  if (pedido.method !== 'POST') return error('metodo', 405);
  let c;
  try {
    c = await pedido.json();
  } catch {
    return error('formato');
  }
  if (!c || typeof c !== 'object') return error('formato');

  const base = getStore({ name: 'sala', consistency: 'strong' });
  const claves = async (prefix) => (await base.list({ prefix })).blobs.map((b) => b.key);
  const leer = async (prefix) => {
    const ks = await claves(prefix);
    const vs = await Promise.all(ks.map((k) => base.get(k, { type: 'json' })));
    return ks.map((k, i) => [k, vs[i]]).filter(([, v]) => v);
  };
  const borrar = (ks) => Promise.all(ks.map((k) => base.delete(k)));

  // ---- Panel de quien facilita ----
  if (typeof c.pin === 'string') {
    if (hash('panel:' + c.pin.trim().toLowerCase()) !== PANEL) return error('clave', 403);
    if (c.op === 'borrar') {
      await borrar(await claves(''));
      return responder({ ok: 1 });
    }
    if (c.op === 'quitar') {
      if (!/^[0-9a-f]{16}$/.test(c.id || '')) return error('formato');
      await borrar([`p/${c.id}`, ...(await claves(`m/${c.id}/`))]);
    }
    const [gente, tableros, miradas] = await Promise.all([leer('p/'), leer('r/'), leer('m/')]);
    let total = await base.get('z/total', { type: 'json' });
    if (c.op === 'cerrar' && !total) {
      if (tableros.length < MIN_GRUPO) return error('pocos', 409);
      total = { n: tableros.length, ar: [0, 0, 0, 0], t: [0, 0, 0], o: [0, 0, 0, 0, 0], g: null };
      for (const [, v] of tableros) {
        v.slice(0, 4).forEach((x, i) => (total.ar[i] += x));
        v.slice(4, 7).forEach((x, i) => (total.t[i] += x));
        total.o[v[7]]++;
      }
      // La mirada de los otros, solo como promedio de todo el grupo
      if (miradas.length >= MIN_GRUPO * 2) {
        const g = [0, 1, 2, 3].map((i) => miradas.map(([, m]) => m.a[i]).filter((x) => x < 4));
        if (g.every((l) => l.length >= MIN_GRUPO)) total.g = g.map((l) => 1 + l.reduce((a, b) => a + b, 0) / l.length);
      }
      await base.setJSON('z/total', total);
    }
    return responder({
      gente: gente.map(([k, v]) => ({ id: k.slice(2), n: v.n })).sort((a, b) => a.n.localeCompare(b.n)),
      tableros: tableros.length,
      miradas: miradas.length,
      total,
    });
  }

  // ---- Participantes ----
  if (igualar(String(c.sala || '')) !== SALA) return error('sala', 403);
  if (!/^[0-9a-f]{16}$/.test(c.id || '') || !/^[0-9a-f]{32}$/.test(c.t || '')) return error('formato');
  const { id, t } = c;
  const yo = await base.get(`p/${id}`, { type: 'json' });
  if (yo && yo.h !== hash('p' + t)) return error('permiso', 403);
  const miTablero = `r/${hash('r' + t)}`;
  const firma = (para) => `m/${para}/${hash('m' + t + para)}`;

  if (c.op === 'entrar') {
    const n = String(c.n || '').trim().slice(0, 18);
    if (!n) return error('nombre');
    const gente = await leer('p/');
    if (gente.some(([k, v]) => k !== `p/${id}` && igualar(v.n) === igualar(n))) return error('repetido', 409);
    if (!yo && gente.length >= MAX_GENTE) return error('lleno', 409);
    await base.setJSON(`p/${id}`, { n, h: hash('p' + t) });
    return responder({ ok: 1 });
  }
  if (!yo) return error('afuera', 404);

  if (c.op === 'tablero') {
    const v = c.v;
    if (!Array.isArray(v) || v.length !== 8 || !v.every((x, i) => entero(x, TOPES[i]))) return error('formato');
    await base.setJSON(miTablero, v);
    return responder({ ok: 1 });
  }
  if (c.op === 'mirar') {
    const { para, a, v, m } = c;
    if (para === id || !/^[0-9a-f]{16}$/.test(para || '')) return error('formato');
    if (!Array.isArray(a) || a.length !== 4 || !a.every((x) => entero(x, 4)) || !entero(v, 7) || !entero(m, 7)) return error('formato');
    if (!(await base.get(`p/${para}`, { type: 'json' }))) return error('noesta', 409);
    await base.setJSON(firma(para), { a, v, m });
    return responder({ ok: 1 });
  }
  if (c.op === 'salir') {
    const mias = (await claves('m/')).filter((k) => {
      const para = k.split('/')[1];
      return para === id || k === firma(para);
    });
    await borrar([`p/${id}`, miTablero, ...mias]);
    return responder({ ok: 1 });
  }
  if (c.op === 'gente') {
    const [gente, todas] = await Promise.all([leer('p/'), claves('m/')]);
    const ids = gente.map(([k]) => k.slice(2)).sort();
    const yoI = ids.indexOf(id);
    const ronda = [...ids.slice(yoI + 1), ...ids.slice(0, yoI)]; // empieza por quien sigue, así todos reciben parejo
    const nombre = Object.fromEntries(gente.map(([k, v]) => [k.slice(2), v.n]));
    const hechas = new Set(todas);
    const recibidas = todas.filter((k) => k.startsWith(`m/${id}/`));
    let me = null;
    if (recibidas.length >= MIN_MIRADAS) {
      const L = (await Promise.all(recibidas.map((k) => base.get(k, { type: 'json' })))).filter(Boolean);
      const contar = (k) => {
        const r = {};
        L.forEach((x) => (r[x[k]] = (r[x[k]] || 0) + 1));
        return Object.entries(r).map(([i, n]) => [+i, n]).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
      };
      me = {
        n: L.length,
        a: [0, 1, 2, 3].map((i) => {
          const s = L.map((x) => x.a[i]).filter((x) => x < 4);
          return s.length < 2 ? null : Math.round((1 + s.reduce((a, b) => a + b, 0) / s.length) * 100) / 100;
        }),
        v: contar('v'),
        m: contar('m'),
      };
    }
    return responder({
      gente: ronda.map((x) => ({ id: x, n: nombre[x], ok: hechas.has(firma(x)) ? 1 : 0 })),
      recibidas: recibidas.length,
      me,
    });
  }
  return error('op');
};

export const config = { path: '/api/sala' };
