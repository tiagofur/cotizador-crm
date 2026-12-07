/* Migra las notas "Seguimiento: ..." a interacciones del historial y limpia
   la nota de duplicado ya resuelta de Carpinteria Patio Madera.
   (El Patio Madera sin telefono ya fue eliminado a mano; aqui solo se verifica.)
   Ejecutar con cwd = raíz del proyecto:
     bun scripts/seguimientos-to-interactions.ts            (simulacro)
     bun scripts/seguimientos-to-interactions.ts --apply    (escritura real)
   Re-ejecutable: omite clientes cuya nota ya no trae "Seguimiento:" o que ya
   tienen una interacción [Importado] con el mismo contenido. */
import { db } from '@/lib/db';

const IMPORT_TAG = '[Importado]';
const PATIO_NOTE = 'Posible duplicado: “Patio Madera” (Puerto Vallarta, patiomadera.com) — validar si es la misma empresa.';

const norm = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

function classify(text: string): 'WHATSAPP' | 'VISITA' | 'NOTA' {
  const t = norm(text);
  // VISITA solo si describe una visita ya realizada (no "bueno para visita" ni "quiere visitar")
  if (
    t.includes('se hizo una visita') || t.includes('visita 2x') ||
    t.includes('visita al personal') || t.includes('fuimos al taller')
  ) return 'VISITA';
  if (t.includes('whatsapp') || t.includes('wpp') || t.includes('contacto')) return 'WHATSAPP';
  return 'NOTA';
}

function subjectFor(text: string): string {
  const t = norm(text);
  if (t === 'contacto whatsapp') return 'Primer contacto por WhatsApp';
  if (t.includes('intento de contacto fallido')) return 'Intento de contacto fallido';
  if (t.includes('no encontramos')) return 'Visita sin contacto';
  if (t.includes('bueno para visita')) return 'Contacto inicial';
  if (t.includes('nivel muy alto')) return 'Nota de calificación del prospecto';
  if (t.includes('quiere visitar la fabrica')) return 'Cliente interesado en visitar la fábrica';
  if (t.includes('se le envio el catalogo')) return 'Visita y envío de catálogo';
  if (t.includes('visita al personal')) return 'Visita al taller';
  return 'Primer contacto';
}

async function main() {
  const apply = process.argv.includes('--apply');
  const now = new Date();
  let created = 0, cleaned = 0, skipped = 0;

  // 1) Verificación: el Patio Madera sin teléfono ya no debe existir
  const patios = await db.client.findMany({ where: { name: { contains: 'Patio Madera' } } });
  const ghost = patios.find((c) => c.name === 'Patio Madera' && !c.phone);
  if (ghost) {
    console.error(`CONFLICTO: «Patio Madera» sin teléfono aún existe (id ${ghost.id}) — elimínalo a mano primero`);
    process.exitCode = 2;
    return;
  }
  console.log(`ok — sin duplicado de Patio Madera (${patios.map((c) => c.name).join(', ') || 'ninguno'})`);

  const clients = await db.client.findMany({
    where: { OR: [{ notes: { contains: 'Seguimiento:' } }, { notes: { contains: 'Posible duplicado' } }] },
    include: { interactions: true },
  });
  console.log(`clientes con notas a migrar: ${clients.length}`);

  for (const c of clients) {
    const lines = (c.notes ?? '').split('\n');
    const segLines = lines.filter((l) => l.trimStart().startsWith('Seguimiento:'));
    const keep = lines.filter((l) => {
      const t = l.trim();
      if (t.startsWith('Seguimiento:')) return false;
      if (t === PATIO_NOTE) return false;
      return true;
    });
    const removedPatio = lines.length - segLines.length - keep.length;
    const contents = segLines.map((l) => l.replace(/^\s*Seguimiento:\s*/, '').trim()).filter(Boolean);
    const existing = new Set(
      c.interactions.filter((i) => i.content.startsWith(IMPORT_TAG)).map((i) => norm(i.content)),
    );
    const fresh = contents.filter((t) => !existing.has(norm(`${IMPORT_TAG} ${t}`)));

    if (fresh.length === 0 && removedPatio === 0) {
      console.log(`[=] «${c.name}»: nada pendiente — se omite`);
      skipped++;
      continue;
    }
    console.log(`[+] «${c.name}»: ${fresh.length} interacción(es)${removedPatio ? ' + limpia nota Patio Madera' : ''}`);
    for (const t of fresh) console.log(`      ${classify(t)} | ${subjectFor(t)} | ${t.slice(0, 90)}`);

    if (!apply) {
      created += fresh.length;
      if (removedPatio) cleaned++;
      continue;
    }
    await db.$transaction(async (tx) => {
      for (const t of fresh) {
        await tx.interaction.create({
          data: {
            clientId: c.id,
            type: classify(t),
            subject: subjectFor(t),
            content: `${IMPORT_TAG} ${t}`,
            occurredAt: now,
          },
        });
      }
      const notes = keep.join('\n').trim() || null;
      // lastContactAt solo avanza cuando se crean interacciones (igual que la
      // ruta POST); si solo se limpió una nota, la fecha no se toca.
      const patch: { notes: string | null; lastContactAt?: Date } = { notes };
      if (fresh.length > 0) {
        patch.lastContactAt = c.lastContactAt && c.lastContactAt > now ? c.lastContactAt : now;
      }
      await tx.client.update({ where: { id: c.id }, data: patch });
    });
    created += fresh.length;
    if (removedPatio) cleaned++;
  }
  console.log(`--- ${apply ? 'APLICADO' : 'SIMULACRO (nada escrito; usa --apply)'}: interacciones=${created} notasPatioLimpiadas=${cleaned} omitidos=${skipped} ---`);
  const left = await db.client.count({ where: { notes: { contains: 'Seguimiento:' } } });
  console.log(`clientes que aún conservan "Seguimiento:" en notas: ${left}`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
