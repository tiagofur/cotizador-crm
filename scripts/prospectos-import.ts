/* Importa prospectos del manifiesto generado por scripts/prospectos-manifest.py.
   Ejecutar con cwd = raíz del proyecto:
     bun scripts/prospectos-import.ts            (simulacro, no escribe)
     bun scripts/prospectos-import.ts --apply    (escritura real)
   Re-ejecutable: los ya importados se detectan por nombre normalizado y se
   omiten; los update solo agregan líneas de notas que aún no existan. */
import { readFileSync } from 'node:fs';
import { db } from '@/lib/db';

type CreateAction = {
  action: 'create'; rows: number[]; name: string; kind: string; stage: string;
  phone: string | null; phoneDigits: string; email: string | null;
  address: string | null; city: string | null; notes: string | null; warnings: string[];
};
type UpdateAction = {
  action: 'update'; rows: number[];
  match: { phoneDigits: string; nameNorm: string };
  excelName: string; notesAppend: string[]; warnings: string[];
};
type Manifest = { summary: Record<string, unknown>; actions: (CreateAction | UpdateAction)[] };

const norm = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '');

const KINDS = new Set(['CARPINTERO', 'DISTRIBUIDOR', 'FABRICA', 'PROSPECTO', 'OTRO']);
const STAGES = new Set(['NUEVO', 'PROSPECTANDO', 'CONTACTADO', 'COTIZADO', 'NEGOCIACION', 'GANADO', 'PERDIDO']);

async function main() {
  const apply = process.argv.includes('--apply');
  const manifest: Manifest = JSON.parse(readFileSync('scripts/prospectos-manifest.json', 'utf-8'));
  const existing = await db.client.findMany();
  const byName = new Map(existing.map((c) => [norm(c.name), c]));
  const byPhone = new Map<string, typeof existing>();
  for (const c of existing) {
    const d = digits(c.phone);
    if (!d) continue;
    if (!byPhone.has(d)) byPhone.set(d, []);
    byPhone.get(d)!.push(c);
  }

  let created = 0, updated = 0, skipped = 0, conflicts = 0;
  for (const a of manifest.actions) {
    const tag = a.rows.map((n) => `F${n}`).join('+');
    if (a.action === 'update') {
      const cands = byPhone.get(a.match.phoneDigits) ?? [];
      if (cands.length !== 1) {
        console.error(`[${tag}] UPDATE «${a.excelName}»: se esperaba 1 coincidencia por teléfono, hay ${cands.length} — se omite`);
        conflicts++;
        continue;
      }
      const c = cands[0];
      const have = new Set((c.notes ?? '').split('\n').map((l) => norm(l)));
      const fresh = a.notesAppend.filter((l) => l.trim() && !have.has(norm(l)));
      if (fresh.length === 0) {
        console.log(`[${tag}] UPDATE «${c.name}»: notas ya presentes — se omite`);
        skipped++;
        continue;
      }
      console.log(`[${tag}] UPDATE «${c.name}»: agrega ${fresh.length} línea(s) a notas`);
      for (const l of fresh) console.log(`      + ${l.slice(0, 110)}`);
      if (apply) {
        const notes = (c.notes ? c.notes.replace(/\s+$/, '') + '\n' : '') + fresh.join('\n');
        await db.client.update({ where: { id: c.id }, data: { notes } });
        updated++;
      }
      continue;
    }
    if (!KINDS.has(a.kind) || !STAGES.has(a.stage) || !a.name.trim()) {
      console.error(`[${tag}] CREATE inválido (${a.name} / ${a.kind} / ${a.stage}) — se omite`);
      conflicts++;
      continue;
    }
    const same = byName.get(norm(a.name));
    if (same) {
      console.log(`[${tag}] UPDATE-equivalente «${a.name}»: ya existe (id …${same.id.slice(-6)}) — se omite`);
      skipped++;
      continue;
    }
    const clash = a.phoneDigits ? (byPhone.get(a.phoneDigits) ?? []) : [];
    if (clash.length > 0) {
      console.error(`[${tag}] CREATE «${a.name}»: teléfono ${a.phone} ya usado por «${clash.map((c) => c.name).join(', ')}» — se omite`);
      conflicts++;
      continue;
    }
    console.log(`[${tag}] CREATE «${a.name}» | ${a.kind} | ${a.phone ?? '(sin teléfono)'} | ${a.city ?? '(sin ciudad)'}`);
    for (const w of a.warnings) console.log(`      AVISO manifiesto: ${w}`);
    if (apply) {
      const c = await db.client.create({
        data: {
          name: a.name, kind: a.kind, stage: a.stage,
          phone: a.phone, email: a.email, address: a.address, city: a.city, notes: a.notes,
        },
      });
      byName.set(norm(c.name), c);
      if (a.phoneDigits) {
        if (!byPhone.has(a.phoneDigits)) byPhone.set(a.phoneDigits, []);
        byPhone.get(a.phoneDigits)!.push(c);
      }
      created++;
    }
  }
  console.log(`--- ${apply ? 'APLICADO' : 'SIMULACRO (nada escrito; usa --apply para escribir)'}: creados=${created} actualizados=${updated} omitidos=${skipped} conflictos=${conflicts} ---`);
  if (conflicts > 0) process.exitCode = 2;
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
