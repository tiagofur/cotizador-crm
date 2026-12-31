import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Portal de Distribuidores',
  description: 'Cotiza muebles y proyectos y da seguimiento a tus pedidos.',
};

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return children;
}
