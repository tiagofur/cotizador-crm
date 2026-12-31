'use client';

/* Portal del distribuidor: proyectos de cocina con precios de lista, sus clientes
   finales y su cuenta. Sin costos ni parámetros internos de la fábrica. */

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/lib/use-session';
import type { DistributorCatalogDTO, DistributorProjectDTO, EndCustomerDTO } from '@/lib/distributors';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Hammer, Loader2, LogOut, Package, Users, UserCog, PlusCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import ChangePasswordDialog from './change-password-dialog';
import PortalProjects from './portal-projects';
import PortalProjectEditor from './portal-project-editor';
import PortalCustomers from './portal-customers';

type View = 'proyectos' | 'nuevo' | 'clientes' | 'cuenta';

interface EditingTarget {
  project: DistributorProjectDTO;
}

export default function DistributorPortal() {
  const router = useRouter();
  const { user, loading, refresh } = useSession();
  const [view, setView] = useState<View>('proyectos');
  const [catalog, setCatalog] = useState<DistributorCatalogDTO | null>(null);
  const [projects, setProjects] = useState<DistributorProjectDTO[] | null>(null);
  const [customers, setCustomers] = useState<EndCustomerDTO[] | null>(null);
  // Cerrojo derivado de la sesión en cada render + override local tras cambiar la contraseña,
  // para desbloquear sin recargar. serverLock cubre el caso de sesión desactualizada.
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [serverLock, setServerLock] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [editing, setEditing] = useState<EditingTarget | null>(null);
  const locked = (!!user?.mustChangePassword || serverLock) && !passwordChanged;

  const refreshProjects = useCallback(async () => {
    try {
      const res = await fetch('/api/portal/distributor/projects', { cache: 'no-store' });
      if (res.ok) setProjects(await res.json());
    } catch {
      toast.error('No se pudo conectar con el servidor');
    }
  }, []);

  const refreshCustomers = useCallback(async () => {
    try {
      const res = await fetch('/api/portal/distributor/customers', { cache: 'no-store' });
      if (res.ok) setCustomers(await res.json());
    } catch {
      toast.error('No se pudo conectar con el servidor');
    }
  }, []);

  /* Carga inicial de las tres fuentes del portal; distingue el cerrojo de contraseña
     temporal (403 CHANGE_PASSWORD) de un fallo de red, que sí se puede reintentar. */
  const loadAll = useCallback(async () => {
    setLoadError(false);
    try {
      const [catalogRes, projectsRes, customersRes] = await Promise.all([
        fetch('/api/portal/distributor/catalog', { cache: 'no-store' }),
        fetch('/api/portal/distributor/projects', { cache: 'no-store' }),
        fetch('/api/portal/distributor/customers', { cache: 'no-store' }),
      ]);
      for (const res of [catalogRes, projectsRes, customersRes]) {
        if (res.status === 403) {
          const data = await res.json().catch(() => null);
          if (data?.code === 'CHANGE_PASSWORD') {
            setServerLock(true);
            setPasswordChanged(false);
            return;
          }
        }
      }
      if (!catalogRes.ok || !projectsRes.ok || !customersRes.ok) throw new Error('portal');
      const [catalogData, projectsData, customersData] = await Promise.all([
        catalogRes.json(),
        projectsRes.json(),
        customersRes.json(),
      ]);
      setCatalog(catalogData);
      setProjects(projectsData);
      setCustomers(customersData);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    // Con el cerrojo activo o antes de conocer la sesión no se carga nada: todas las rutas responden CHANGE_PASSWORD
    if (loading || !user || locked) return;
    void loadAll();
  }, [loading, user, locked, loadAll]);

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      toast.error('No se pudo conectar con el servidor');
      return;
    }
    router.replace('/login');
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50">
        <Loader2 className="w-6 h-6 animate-spin text-stone-400" aria-label="Cargando" />
      </div>
    );
  }

  if (!user) {
    // Sin sesión page.tsx ya manda a /login; no se muestra nada mientras tanto
    return null;
  }

  if (locked) {
    return (
      <ChangePasswordDialog
        open
        forced
        onDone={() => {
          // Desbloquea al instante; refresh() alinea user.mustChangePassword con el servidor
          setPasswordChanged(true);
          setServerLock(false);
          void refresh();
        }}
      />
    );
  }

  const tabs: { id: View; label: string; icon: React.ElementType; badge?: number }[] = [
    { id: 'proyectos', label: 'Proyectos', icon: Package, badge: projects?.filter((p) => p.factory === 'POR_APROBAR' || p.factory === 'RECHAZADA').length },
    { id: 'nuevo', label: editing ? 'Editar proyecto' : 'Nuevo proyecto', icon: PlusCircle },
    { id: 'clientes', label: 'Mis clientes', icon: Users },
    { id: 'cuenta', label: 'Mi cuenta', icon: UserCog },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-stone-50">
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-stone-200">
        <div className="max-w-7xl mx-auto px-4">
          <div className="flex items-center gap-3 h-14">
            <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-amber-600 text-white shrink-0">
              <Hammer className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold leading-tight truncate">
                {catalog?.distributor.company || catalog?.distributor.name || 'Portal de distribuidores'}
              </h1>
              <p className="text-[11px] sm:text-xs text-stone-500 leading-tight hidden sm:block">
                Cotiza muebles con tu precio y da seguimiento a tus proyectos
              </p>
            </div>
            <div className="ml-auto flex items-center gap-2 text-xs text-stone-500">
              {catalog && (
                <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-emerald-800">
                  Tu precio: <span className="font-semibold">−{Math.round(catalog.distributor.discount * 100)}%</span> sobre lista
                </span>
              )}
              <Button variant="ghost" size="sm" onClick={logout} title="Cerrar sesión" aria-label="Cerrar sesión" className="h-8 gap-1.5 text-stone-500 hover:text-stone-800">
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline text-xs font-medium">Salir</span>
              </Button>
            </div>
          </div>
          <nav aria-label="Navegación del portal" className="flex gap-1 overflow-x-auto no-scrollbar -mb-px pb-0">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = view === t.id || (t.id === 'nuevo' && editing);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setView(t.id);
                    if (t.id !== 'nuevo') setEditing(null);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-1.5 px-3 sm:px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded-t-md shrink-0',
                    active
                      ? 'border-amber-600 text-amber-700 bg-amber-50/60'
                      : 'border-transparent text-stone-500 hover:text-stone-800 hover:bg-stone-50'
                  )}
                >
                  <Icon className="w-4 h-4" />
                  {t.label}
                  {t.id === 'proyectos' && !!t.badge && (
                    <span className="ml-0.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold leading-5 bg-violet-500 text-white">
                      {t.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 py-6">
        {!catalog || !projects || !customers ? (
          loadError ? (
            <div className="flex flex-col items-center justify-center gap-4 py-24 text-center">
              <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-4 py-2.5">
                No se pudo cargar tu portal. Revisa tu conexión e inténtalo de nuevo.
              </p>
              <Button onClick={() => void loadAll()} className="bg-brand-600 hover:bg-brand-700 text-white">
                Reintentar
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-24 text-stone-500">
              <Loader2 className="w-8 h-8 animate-spin text-amber-600" aria-hidden />
              <p className="text-sm">Cargando tu portal…</p>
            </div>
          )
        ) : view === 'proyectos' ? (
          <PortalProjects
            projects={projects}
            onRefresh={refreshProjects}
            onEdit={(project) => {
              setEditing({ project });
              setView('nuevo');
            }}
            onNew={() => {
              setEditing(null);
              setView('nuevo');
            }}
          />
        ) : view === 'nuevo' ? (
          <PortalProjectEditor
            catalog={catalog}
            customers={customers}
            editing={editing?.project ?? null}
            onSaved={async () => {
              setEditing(null);
              setView('proyectos');
              await refreshProjects();
            }}
            onCancel={() => {
              setEditing(null);
              setView('proyectos');
            }}
            onRefreshCustomers={refreshCustomers}
          />
        ) : view === 'clientes' ? (
          <PortalCustomers customers={customers} onRefresh={refreshCustomers} />
        ) : (
          <AccountView
            name={user.name}
            company={catalog.distributor.company}
            companyName={catalog.companyName}
            discount={catalog.distributor.discount}
            deliveryDays={catalog.deliveryDays}
            onChangePassword={() => setAccountOpen(true)}
            onLogout={logout}
          />
        )}
      </main>

      <footer className="mt-auto bg-white border-t border-stone-200">
        <div className="max-w-7xl mx-auto px-4 py-3 text-xs text-stone-500 flex flex-col sm:flex-row justify-between gap-1">
          <span>Fabricado por {catalog?.companyName || 'la fábrica'} · Precios en MXN · IVA {catalog ? Math.round(catalog.ivaRate * 100) : 16}%</span>
          <span>Entrega estimada de muebles: {catalog?.deliveryDays ?? 30} días desde la venta</span>
        </div>
      </footer>

      <ChangePasswordDialog open={accountOpen} forced={false} onClose={() => setAccountOpen(false)} />
    </div>
  );
}

function AccountView({
  name,
  company,
  companyName,
  discount,
  deliveryDays,
  onChangePassword,
  onLogout,
}: {
  name: string;
  company: string | null;
  companyName: string;
  discount: number;
  deliveryDays: number;
  onChangePassword: () => void;
  onLogout: () => void;
}) {
  return (
    <div className="max-w-md mx-auto space-y-4">
      <div className="flex flex-col items-center gap-2 pt-4 text-center">
        <div className="flex items-center justify-center w-12 h-12 rounded-xl bg-amber-600 text-white shadow-sm">
          <UserCog className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-stone-900">{name}</h2>
        <p className="text-sm text-stone-500">{company || `Distribuidor de ${companyName || 'la fábrica'}`}</p>
      </div>
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
        Tu precio de compra: <strong>−{Math.round(discount * 100)}%</strong> sobre el precio de lista. El precio a tu cliente lo defines proyecto por proyecto.
      </div>
      <div className="rounded-lg border border-stone-200 bg-white px-3 py-2.5 text-sm text-stone-600">
        La fábrica entrega tu pedido en <strong>{deliveryDays} días</strong> estimados desde que aprueba tu venta. Después lo entregas e instalas tú a tu cliente.
      </div>
      <div className="flex flex-col gap-2">
        <Button variant="outline" onClick={onChangePassword}>
          Cambiar contraseña
        </Button>
        <Button variant="outline" onClick={onLogout} className="text-red-600 hover:bg-red-50 hover:text-red-700 border-red-200">
          <LogOut className="w-4 h-4" />
          Cerrar sesión
        </Button>
      </div>
    </div>
  );
}
