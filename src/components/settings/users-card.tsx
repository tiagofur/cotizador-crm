'use client';

/* ============================================================
 * UsersCard — Administración de usuarios en Configuración (ADMIN)
 * Altas internas (ADMIN/TIENDA), edición, activar/desactivar,
 * contraseñas y cambio de rol (solo entre roles internos).
 * Las cuentas del portal (CLIENTE/DISTRIBUIDOR) nacen desde la
 * ficha del cliente; aquí solo se ven y se les restablece acceso.
 * ============================================================ */

import { useCallback, useEffect, useState } from 'react';
import type { UserDTO, UserRole } from '@/lib/types';
import { USER_ROLE_LABELS } from '@/lib/types';
import { useSession } from '@/lib/use-session';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Copy, KeyRound, Loader2, Pencil, Trash2, UserPlus, Users } from 'lucide-react';

/* Duplicada a propósito: la original vive en lib/server/auth, que no se puede
   importar del cliente porque arrastra la conexión a la base de datos */
const MIN_PASSWORD_LENGTH = 8;

/** Roles que entran a esta app; los de portal se gestionan desde la ficha del cliente */
const INTERNAL_ROLES: UserRole[] = ['ADMIN', 'TIENDA'];

const ROLE_BADGE: Record<string, string> = {
  ADMIN: 'bg-amber-50 text-amber-800 border-amber-200',
  TIENDA: 'bg-stone-100 text-stone-600 border-stone-200',
  CLIENTE: 'bg-violet-50 text-violet-800 border-violet-200',
  DISTRIBUIDOR: 'bg-violet-50 text-violet-800 border-violet-200',
};

const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export function UsersCard() {
  const { user: me } = useSession();
  const [users, setUsers] = useState<UserDTO[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editFor, setEditFor] = useState<UserDTO | null>(null);
  const [resetFor, setResetFor] = useState<UserDTO | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<UserDTO | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [toggleBusyId, setToggleBusyId] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    const res = await fetch('/api/users', { cache: 'no-store' });
    // El GET ya ordena: activos primero y luego por nombre
    if (res.ok) setUsers(await res.json());
    else toast.error('No se pudo cargar la lista de usuarios');
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function toggleActive(u: UserDTO, active: boolean) {
    setToggleBusyId(u.id);
    try {
      const res = await fetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        // Ej. «No puedes desactivar al único administrador»
        toast.error((data as { error?: string })?.error || 'No se pudo cambiar el estado');
        return;
      }
      toast.success(active ? 'Usuario activado' : 'Usuario desactivado');
      await loadUsers();
    } finally {
      setToggleBusyId(null);
    }
  }

  async function doDelete(u: UserDTO) {
    setDeleteBusy(true);
    try {
      const res = await fetch(`/api/users/${u.id}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo eliminar el usuario');
        return;
      }
      toast.success(`Usuario ${u.name} eliminado`);
      setConfirmDelete(null);
      await loadUsers();
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="h-4 w-4 text-amber-600" aria-hidden="true" />
            Usuarios
          </CardTitle>
          <CardDescription>
            Cuentas de la app interna y accesos del portal: altas, contraseñas, roles y estado.
          </CardDescription>
        </div>
        <Button type="button" size="sm" onClick={() => setCreateOpen(true)} className="bg-brand-600 text-white hover:bg-brand-700">
          <UserPlus className="h-4 w-4" aria-hidden />
          Nuevo usuario interno
        </Button>
      </CardHeader>
      <CardContent>
        {users === null ? (
          <div className="flex items-center justify-center py-10 text-stone-500">
            <Loader2 className="w-5 h-5 animate-spin text-amber-600" aria-label="Cargando usuarios" />
          </div>
        ) : users.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center text-stone-500">
            <Users className="w-8 h-8 text-stone-300" aria-hidden />
            <p className="text-sm">Todavía no hay usuarios. Crea el primero con «Nuevo usuario interno».</p>
          </div>
        ) : (
          <div className="rounded-lg border border-stone-200 overflow-x-auto">
            <Table>
              <TableHeader className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-white">
                <TableRow>
                  <TableHead className="text-xs">Usuario</TableHead>
                  <TableHead className="text-xs">Rol</TableHead>
                  <TableHead className="text-xs">Acceso</TableHead>
                  <TableHead className="text-xs">Cliente vinculado</TableHead>
                  <TableHead className="text-xs text-center">Estado</TableHead>
                  <TableHead className="text-xs text-right">
                    <span className="sr-only">Acciones</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => {
                  const isSelf = u.id === me?.id;
                  return (
                    <TableRow key={u.id} className={!u.active ? 'opacity-60' : undefined}>
                      <TableCell className="text-sm font-medium text-stone-800">
                        {u.name}
                        {isSelf && (
                          <Badge variant="outline" className="ml-1.5 text-[10px] text-stone-400">
                            tu cuenta
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="outline" className={ROLE_BADGE[u.role]}>
                          {USER_ROLE_LABELS[u.role]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-stone-600">{u.email ?? u.phone ?? '—'}</TableCell>
                      <TableCell className="text-xs text-stone-600">{u.client?.name ?? '—'}</TableCell>
                      <TableCell className="text-center">
                        <div className="flex flex-col items-center gap-1">
                          {me && isSelf ? (
                            // Sin switch en tu propia fila: desactivarte a ti mismo te cierra la sesión al instante
                            <Badge variant="secondary" className="bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Activa
                            </Badge>
                          ) : toggleBusyId === u.id ? (
                            <Loader2 className="h-4 w-4 animate-spin text-stone-400" aria-hidden />
                          ) : (
                            <Switch
                              checked={u.active}
                              onCheckedChange={(v) => void toggleActive(u, v === true)}
                              aria-label={`Usuario ${u.name} activo`}
                            />
                          )}
                          {u.mustChangePassword && (
                            <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-200">
                              Contraseña temporal pendiente
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-stone-400 hover:text-amber-700"
                            onClick={() => setEditFor(u)}
                            aria-label={`Editar usuario ${u.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-stone-400 hover:text-amber-700"
                            onClick={() => setResetFor(u)}
                            aria-label={`Cambiar contraseña de ${u.name}`}
                          >
                            <KeyRound className="h-3.5 w-3.5" aria-hidden />
                          </Button>
                          {/* Oculto hasta conocer la sesión: ni un clic de carrera debe poder
                              borrarte a ti mismo aunque la API lo permita con otro admin */}
                          {me && !isSelf && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-stone-400 hover:text-red-600"
                              onClick={() => setConfirmDelete(u)}
                              aria-label={`Eliminar usuario ${u.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      {/* Alta de usuario interno */}
      <NewInternalUserDialog open={createOpen} onClose={() => setCreateOpen(false)} onCreated={() => void loadUsers()} />

      {/* Edición de datos y rol */}
      {editFor && <EditUserDialog user={editFor} onClose={() => setEditFor(null)} onSaved={() => void loadUsers()} />}

      {/* Contraseña nueva o temporal */}
      {resetFor && <ResetPasswordDialog user={resetFor} onClose={() => setResetFor(null)} onSaved={() => void loadUsers()} />}

      {/* Confirmación de eliminación */}
      <AlertDialog open={!!confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar el usuario {confirmDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Perderá el acceso a la app o al portal. La ficha CRM vinculada y sus proyectos se conservan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (confirmDelete) void doDelete(confirmDelete);
              }}
              disabled={deleteBusy}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              {deleteBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Eliminando…
                </>
              ) : (
                'Eliminar'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/* ---------------- Alta de usuario interno ---------------- */

interface NewUserForm {
  name: string;
  role: UserRole;
  email: string;
  phone: string;
  password: string;
}

const EMPTY_NEW_USER: NewUserForm = { name: '', role: 'TIENDA', email: '', phone: '', password: '' };

function NewInternalUserDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState<NewUserForm>(EMPTY_NEW_USER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof NewUserForm>(key: K, value: NewUserForm[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // Limpiar al reabrir: que una contraseña tecleada para otro usuario no quede en el formulario
  useEffect(() => {
    if (open) {
      setForm(EMPTY_NEW_USER);
      setError(null);
    }
  }, [open]);

  async function submit() {
    if (!form.name.trim()) return;
    const email = form.email.trim();
    if (email && !isEmail(email)) {
      setError('El correo no es válido');
      return;
    }
    if (!email && !form.phone.trim()) {
      setError('Escribe un correo o un teléfono para iniciar sesión');
      return;
    }
    if (form.password.length < MIN_PASSWORD_LENGTH) {
      setError(`La contraseña necesita al menos ${MIN_PASSWORD_LENGTH} caracteres`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name.trim(),
          role: form.role,
          email: email || null,
          phone: form.phone.trim() || null,
          password: form.password,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo crear el usuario');
        return;
      }
      toast.success('Usuario creado');
      onCreated();
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Nuevo usuario interno</DialogTitle>
          <DialogDescription>
            Entra a esta app con la contraseña que escribas aquí; no recibirá una temporal.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="user-name">Nombre *</Label>
            <Input id="user-name" value={form.name} onChange={(e) => set('name', e.target.value)} autoFocus placeholder="Nombre y apellido" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="user-role">Rol</Label>
            <Select value={form.role} onValueChange={(v) => set('role', v as UserRole)}>
              <SelectTrigger id="user-role" aria-label="Rol del usuario">
                <SelectValue placeholder="Elige un rol…" />
              </SelectTrigger>
              <SelectContent>
                {INTERNAL_ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {USER_ROLE_LABELS[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="user-password">Contraseña *</Label>
            <Input
              id="user-password"
              type="password"
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
              placeholder={`${MIN_PASSWORD_LENGTH} caracteres o más`}
              autoComplete="new-password"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="user-email">Correo</Label>
            <Input id="user-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="usuario@correo.com" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="user-phone">Teléfono</Label>
            <Input id="user-phone" type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="477 123 4567" />
          </div>
        </div>
        <p className="text-[11px] text-stone-500">Entra con su correo o su teléfono; al menos uno es obligatorio.</p>
        {error && (
          <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={submit} disabled={busy || !form.name.trim()} className="bg-brand-600 hover:bg-brand-700 text-white">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <UserPlus className="w-4 h-4" aria-hidden />}
            Crear usuario
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Edición de datos y rol ---------------- */

function EditUserDialog({
  user,
  onClose,
  onSaved,
}: {
  user: UserDTO;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email ?? '');
  const [phone, setPhone] = useState(user.phone ?? '');
  const [role, setRole] = useState<UserRole>(user.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const internal = INTERNAL_ROLES.includes(user.role);

  async function submit() {
    const cleanEmail = email.trim();
    const cleanPhone = phone.trim();
    if (!name.trim()) {
      setError('El nombre no puede quedar vacío');
      return;
    }
    if (cleanEmail && !isEmail(cleanEmail)) {
      setError('El correo no es válido');
      return;
    }
    // El portal entra por correo o teléfono: no dejar al usuario sin ningún acceso
    if (!cleanEmail && !cleanPhone) {
      setError('Escribe un correo o un teléfono para iniciar sesión');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: cleanEmail || null,
          phone: cleanPhone || null,
          // El rol viaja solo si el admin lo movió; la API valida la combinación
          ...(internal && role !== user.role ? { role } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo guardar');
        return;
      }
      toast.success('Usuario actualizado');
      onSaved();
      onClose();
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Editar usuario</DialogTitle>
          <DialogDescription>{user.name}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="edit-user-name">Nombre *</Label>
            <Input id="edit-user-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-user-email">Correo</Label>
            <Input id="edit-user-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-user-phone">Teléfono</Label>
            <Input id="edit-user-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="edit-user-role">Rol</Label>
            {internal ? (
              <>
                <Select value={role} onValueChange={(v) => setRole(v as UserRole)}>
                  <SelectTrigger id="edit-user-role" aria-label="Rol del usuario">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERNAL_ROLES.map((r) => (
                      <SelectItem key={r} value={r}>
                        {USER_ROLE_LABELS[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-stone-500">
                  Solo entre usuarios internos. El último administrador activo no puede bajar a tienda.
                </p>
              </>
            ) : (
              <div className="flex items-center gap-2 rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-500">
                <Badge variant="outline" className={ROLE_BADGE[user.role]}>
                  {USER_ROLE_LABELS[user.role]}
                </Badge>
                Se gestiona desde su ficha
              </div>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={submit} disabled={busy} className="bg-brand-600 hover:bg-brand-700 text-white">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Restablecer contraseña ---------------- */

function ResetPasswordDialog({
  user,
  onClose,
  onSaved,
}: {
  user: UserDTO;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [password, setPassword] = useState('');
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Los internos no tienen flujo de contraseña temporal: la app interna no obliga a cambiarla
  const internal = INTERNAL_ROLES.includes(user.role);

  async function saveOwn() {
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`La contraseña necesita al menos ${MIN_PASSWORD_LENGTH} caracteres`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo cambiar la contraseña');
        return;
      }
      toast.success('Contraseña actualizada');
      onSaved();
      onClose();
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  /** Solo portal: contraseña provisional que deberá cambiar al entrar al portal */
  async function generateTemp() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetPassword: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo generar la contraseña temporal');
        return;
      }
      // Se muestra una sola vez; no se vuelve a leer de la base de datos
      setTempPassword(data.tempPassword as string);
      toast.success('Contraseña temporal generada');
      onSaved();
    } catch {
      setError('No se pudo conectar con el servidor');
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setTempPassword(null);
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Cambiar contraseña</DialogTitle>
          <DialogDescription>
            {tempPassword
              ? 'Comparte la contraseña temporal con el usuario: deberá cambiarla al entrar al portal.'
              : internal
                ? `Escríbele una contraseña nueva de al menos ${MIN_PASSWORD_LENGTH} caracteres.`
                : 'Escríbele una contraseña nueva o genera una temporal que cambiará al entrar al portal.'}
          </DialogDescription>
        </DialogHeader>
        {tempPassword ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="text-xs text-amber-700">Contraseña temporal</p>
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-lg font-bold text-amber-900 select-all">{tempPassword}</code>
                <Button
                  size="icon"
                  variant="outline"
                  className="h-7 w-7"
                  onClick={() => {
                    void navigator.clipboard.writeText(tempPassword);
                    toast.success('Contraseña copiada');
                  }}
                  aria-label="Copiar contraseña temporal"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden />
                </Button>
              </div>
            </div>
            <Button onClick={close} className="w-full bg-brand-600 hover:bg-brand-700 text-white">Listo</Button>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="reset-password">Contraseña nueva</Label>
              <Input
                id="reset-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={`${MIN_PASSWORD_LENGTH} caracteres o más`}
                autoFocus
                autoComplete="new-password"
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>
            )}
            <DialogFooter className={internal ? undefined : 'sm:justify-between'}>
              {internal ? (
                <>
                  <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
                  <Button onClick={saveOwn} disabled={busy} className="bg-brand-600 hover:bg-brand-700 text-white">
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
                    Guardar contraseña
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={() => void generateTemp()}
                    disabled={busy}
                    className="border-amber-200 text-amber-700 hover:bg-amber-50"
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <KeyRound className="w-4 h-4" aria-hidden />}
                    Generar temporal
                  </Button>
                  <Button onClick={saveOwn} disabled={busy || !password} className="bg-brand-600 hover:bg-brand-700 text-white">
                    Guardar
                  </Button>
                </>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
