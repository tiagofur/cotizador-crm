import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';

type Params = { params: Promise<{ id: string }> };

const MATERIAL_TYPES = ['TABLERO', 'CUBIERTA'];

export async function PUT(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    const body = await req.json();
    // El formulario ya valida esto; el servidor no acepta un material sin nombre o con un tipo desconocido
    if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
      return NextResponse.json({ error: 'El nombre del material es obligatorio' }, { status: 400 });
    }
    if (body.type !== undefined && !MATERIAL_TYPES.includes(body.type)) {
      return NextResponse.json({ error: 'Tipo de material inválido' }, { status: 400 });
    }
    const material = await db.material.update({
      where: { id },
      data: {
        name: body.name !== undefined ? body.name.trim() : undefined,
        type: body.type !== undefined ? body.type : undefined,
        costPerM2: body.costPerM2 !== undefined ? body.costPerM2 : undefined,
        costPerMl: body.costPerMl !== undefined ? body.costPerMl : undefined,
        edgeBandCostMl: body.edgeBandCostMl !== undefined ? body.edgeBandCostMl : undefined,
        edgeBandName: body.edgeBandName !== undefined ? body.edgeBandName : undefined,
        sheetWidth: body.sheetWidth !== undefined ? body.sheetWidth : undefined,
        sheetLength: body.sheetLength !== undefined ? body.sheetLength : undefined,
        sheetCost: body.sheetCost !== undefined ? body.sheetCost : undefined,
        thickness: body.thickness !== undefined ? body.thickness : undefined,
        notes: body.notes !== undefined ? body.notes : undefined,
        isMaderado: body.isMaderado !== undefined ? body.isMaderado : undefined,
        active: body.active !== undefined ? body.active : undefined,
      },
    });
    return NextResponse.json(material);
  } catch (e: unknown) {
    const msg = e instanceof Error && e.message.includes('Unique') ? 'Ya existe un material con ese nombre' : 'Error al actualizar material';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    // Un material en uso nunca se borra: se desactiva. Si llegara a borrarse, las piezas de los
    // acabados quedarían sin material y los muebles se cotizarían con costo de tablero 0 sin aviso.
    const deactivate = async (usedBy: string) => {
      await db.material.update({ where: { id }, data: { active: false } });
      return NextResponse.json({
        ok: true,
        deactivated: true,
        message: `Material en uso por ${usedBy}; se desactivó en lugar de eliminarse`,
      });
    };
    if ((await db.piece.count({ where: { materialId: id } })) > 0) return deactivate('piezas de despiece');
    if ((await db.quotation.count({ where: { countertopMaterialId: id } })) > 0) return deactivate('cotizaciones (cubierta)');
    if ((await db.finishProfile.count({ where: { OR: [{ bodyMaterialId: id }, { frontMaterialId: id }] } })) > 0) {
      return deactivate('acabados');
    }
    const settings = await db.settings.findUnique({ where: { id: 'default' } });
    if (settings?.maderadoMaterialId === id) return deactivate('el acabado Maderado');
    if ((await db.maquilaLine.count({ where: { materialId: id } })) > 0) return deactivate('cotizaciones de maquila');
    if ((await db.maquilaPiece.count({ where: { materialId: id } })) > 0) return deactivate('despieces de maquila');

    await db.material.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Error al eliminar material' }, { status: 400 });
  }
}
