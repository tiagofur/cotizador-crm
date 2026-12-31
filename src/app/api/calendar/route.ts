import { NextRequest, NextResponse } from 'next/server';
import { daysBetweenIso, monthGridRange } from '@/lib/calendar-events';
import { getCalendarData } from '@/lib/server/calendar';
import { syncAutoTasksQuietly } from '@/lib/server/tasks/auto';
import { requireInternalActor } from '@/lib/server/tasks/http';
import { isValidDueDate, todayIsoDate } from '@/lib/tasks';

const MAX_RANGE_DAYS = 400;

export async function GET(req: NextRequest) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  await syncAutoTasksQuietly();

  const sp = req.nextUrl.searchParams;
  const rawFrom = sp.get('from');
  const rawTo = sp.get('to');

  let from: string;
  let to: string;
  if (!rawFrom && !rawTo) {
    const today = todayIsoDate();
    const [y, m] = today.split('-').map(Number);
    const grid = monthGridRange(y, m);
    from = grid.from;
    to = grid.to;
  } else {
    if (!rawFrom || !rawTo || !isValidDueDate(rawFrom) || !isValidDueDate(rawTo)) {
      return NextResponse.json(
        { error: 'Parámetros from y to inválidos (usa YYYY-MM-DD)' },
        { status: 400 }
      );
    }
    if (rawFrom > rawTo) {
      return NextResponse.json(
        { error: 'El rango de fechas es inválido (from debe ser menor o igual a to)' },
        { status: 400 }
      );
    }
    if (daysBetweenIso(rawFrom, rawTo) > MAX_RANGE_DAYS) {
      return NextResponse.json(
        { error: `El rango máximo permitido es de ${MAX_RANGE_DAYS} días` },
        { status: 400 }
      );
    }
    from = rawFrom;
    to = rawTo;
  }

  const data = await getCalendarData({ user: auth.user, from, to });
  return NextResponse.json(data);
}
