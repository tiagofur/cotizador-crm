/* Política de cobertura de garantía, versionada. GET la lee (vigente e historial por tipo de trabajo);
   POST (solo ADMIN) crea una versión nueva: la anterior no se edita. Sin versión, la cobertura queda
   «pendiente de configurar». Ver docs/GARANTIAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { isUniqueViolation } from '@/lib/server/payments';
import { retryTransient, serialized } from '@/lib/server/serialize';
import { WARRANTY_KINDS, policyInputProblem, type WarrantyKind } from '@/lib/warranty';

async function readPolicies() {
  const rows = await db.warrantyPolicy.findMany({ orderBy: [{ kind: 'asc' }, { version: 'desc' }] });
  const out = {} as Record<WarrantyKind, { current: (typeof rows)[number] | null; history: typeof rows }>;
  for (const kind of WARRANTY_KINDS) {
    const history = rows.filter((r) => r.kind === kind);
    out[kind] = { current: history[0] ?? null, history };
  }
  return out;
}

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  return NextResponse.json({ policies: await readPolicies() });
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const problem = policyInputProblem(body);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const kind = body.kind as WarrantyKind;
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const user = await getAuthUser(req);
  try {
    // La versión siguiente se calcula y se escribe en fila por tipo de trabajo
    await serialized(`policy:${kind}`, () =>
      retryTransient(() =>
        db.$transaction(async (tx) => {
          const last = await tx.warrantyPolicy.findFirst({ where: { kind }, orderBy: { version: 'desc' }, select: { version: true } });
          await tx.warrantyPolicy.create({
            data: {
              kind,
              version: (last?.version ?? 0) + 1,
              coveredObject: (body.coveredObject as string).trim(),
              startEvent: body.startEvent as string,
              termDays: typeof body.termDays === 'number' ? body.termDays : null,
              conditions: clean(body.conditions),
              exclusions: clean(body.exclusions),
              source: (body.source as string).trim(),
              createdById: user?.id ?? null,
              createdByName: user?.name ?? null,
            },
          });
        })
      )
    );
  } catch (e) {
    if (isUniqueViolation(e)) return NextResponse.json({ error: 'Otra persona acaba de guardar la política: vuelve a intentarlo' }, { status: 409 });
    console.error('POST /api/warranty-policies error:', e);
    return NextResponse.json({ error: 'No se pudo guardar la política' }, { status: 500 });
  }
  return NextResponse.json({ policies: await readPolicies() }, { status: 201 });
}
