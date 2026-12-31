'use client';

import { NotesPanel } from '@/components/notes/notes-panel';

export function QuotationNotes({ quotationId }: { quotationId: string }) {
  return (
    <NotesPanel
      quotationId={quotationId}
      title="Notas internas"
      description="Solo visibles para el equipo interno. Nunca se imprimen en el PDF ni aparecen en el portal."
    />
  );
}
