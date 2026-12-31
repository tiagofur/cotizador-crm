import type { Metadata } from 'next';
import HelpCenter from '@/components/help/HelpCenter';

export const metadata: Metadata = {
  title: 'Centro de Ayuda — Nahú Cocinas',
  description: 'Manual interactivo, buscador y guía de conexión del asistente IA (MCP) para Nahú Cocinas.',
};

export default function AyudaPage() {
  return <HelpCenter />;
}
